"""Retain diagnostics from disposable QA processes without publishing raw streams."""
from hashlib import sha256
import json
import os
from pathlib import Path
import re
import shlex
import struct
import subprocess
import sys
import tempfile
from xml.etree import ElementTree as ET
import zlib
from time import monotonic
from urllib.parse import quote, quote_plus

REDACTED = '[REDACTED]'
FIXTURE_LOGIN = dict(email='reading-fixture@example.test', password='round-nine-fixture-only')
FAKE_KEY = 'local-fake-not-a-secret'
SENSITIVE_NAME = re.compile(r'(token|secret|password|passphrase|api_?key|credential|authorization|cookie|_auth)', re.I)
HEADER = re.compile(r'(?im)\b(authorization|(?:set-)?cookie|x-csrf-token|x-api-key):[^\r\n]*')
FIELD = re.compile(r'''(?ix)(["']?(?:[\w.-]*(?:password|passphrase|token|secret|api_?key|credential|authorization|cookie)|_auth)["']?\s*[:=]\s*)("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|[^\s,;}]+)''')
URL_AUTH = re.compile(r'(https?://)[^\s/]+:[^\s/@]+@', re.I)


CONNECT = {
    'en': ('Your agent, your server', 'Point Bangent at the instance you run. Nothing leaves your network.',
           'Instance URL', 'Connect'),
    'zh': ('你的智能体，你的服务器', '填写你自建的实例地址。数据不会离开你的网络。', '实例地址', '连接'),
}
HINT = 'http://192.168.1.20:3000'
EDIT = 'android.widget.EditText'
VIEW_CLASSES = {EDIT, 'android.widget.FrameLayout', 'android.widget.LinearLayout', 'android.view.View',
                'androidx.compose.ui.platform.ComposeView', 'android.widget.ScrollView',
                'android.widget.TextView', 'android.widget.Button'}
FLAGS = {'checkable', 'checked', 'clickable', 'enabled', 'focusable', 'focused', 'scrollable',
         'long-clickable', 'selected', 'NAF'}


BOUNDS = re.compile(r'\[([0-9]{1,4}),([0-9]{1,4})\]\[([0-9]{1,4}),([0-9]{1,4})\]')


def rectangle(node):
    m = BOUNDS.fullmatch(node.get('bounds', ''))
    if m:
        x, y, r, b = map(int, m.groups())
        if x < r <= 1080 and y < b <= 2400:
            return x, y, r, b
    return None


def actionable(node):
    return (node.get('enabled') == node.get('clickable') == 'true' and rectangle(node) is not None
            and (node.get('class') != EDIT or node.get('focusable') == 'true'))


def button_for(root, label):
    labels = [n for n in root.iter('node') if n.get('text') == label]
    if len(labels) != 1 or not rectangle(labels[0]):
        return None
    target = labels[0]
    if target.get('class') == 'android.widget.Button':
        return target
    return next((n for n in root.iter('node') if target in n and n.get('class') == 'android.view.View'
                 and (n.get('clickable') == 'true' or n.find("node[@class='android.widget.Button']") is not None)), None)


def connect_page(root, origin, filled):
    """Only a closed UIAutomator vocabulary can cross the pre-credential evidence boundary."""
    nodes = list(root.iter('node'))
    fields = [n for n in nodes if n.get('class') == EDIT]
    texts = [n.get('text') for n in nodes]
    langs = [lang for lang, labels in CONNECT.items() if labels[0] in texts]
    lang = langs[0] if len(langs) == 1 else None
    details = dict(language=lang, fields=len(fields), reason='unsafe-content')
    blocked = details, None, None, None
    if (root.tag != 'hierarchy' or root.attrib != {'rotation': '0'} or len(nodes) > 64 or len(fields) > 1
            or any(n.tag != 'node' or n.get('package') != 'dev.bangent.app' for n in list(root.iter())[1:])):
        return blocked
    if not lang:
        details['reason'] = 'controls-incomplete'
        return blocked
    labels = CONNECT[lang]
    if not re.fullmatch(r'http://127\.0\.0\.1:[1-9][0-9]{0,4}', origin) or int(origin.rsplit(':', 1)[1]) > 65535:
        return blocked
    for n in nodes:
        if (n.get('class') not in VIEW_CLASSES or n.get('password') != 'false' or n.get('content-desc') != ''
                or n.get('resource-id') not in ('', 'android:id/content') or not BOUNDS.fullmatch(n.get('bounds', ''))
                or not re.fullmatch('[0-9]{1,2}', n.get('index', ''))
                or set(n.attrib) - FLAGS - {'package', 'class', 'text', 'resource-id', 'index', 'bounds', 'content-desc', 'password'}
                or any(n.get(k) not in ('true', 'false') for k in FLAGS.intersection(n.attrib))):
            return blocked
        permitted = ('', origin) if n.get('class') == EDIT and filled else ('',)
        if n.get('class') == 'android.widget.TextView':
            permitted = (*labels, HINT, '')
        if n.get('text') not in permitted:
            return blocked
    if any(n.text or n.tail for n in root.iter()):
        return blocked
    safe = ET.tostring(root, encoding='utf-8')
    button = button_for(root, labels[-1])
    field = fields[0] if fields else None
    details.update(reason='controls-incomplete', address='absent' if field is None else 'entered' if field.get('text') else 'empty',
                   fieldInteractive=field is not None and actionable(field),
                   buttonEnabled=None if button is None else button.get('enabled') == 'true',
                   buttonInteractive=button is not None and actionable(button))
    if button is not None and not rectangle(button):
        details['reason'] = 'controls-clipped'
        return details, safe, field, None
    scroll = next((n for n in nodes if n.get('class') == 'android.widget.ScrollView' and field in n and button in n), None)
    if field is None or button is None or scroll is None or any(texts.count(text) != 1 for text in labels):
        return details, safe, field, button
    heading = [next(n for n in nodes if n.get('text') == label) for label in labels[:-1]]
    if any(not rectangle(n) for n in (scroll, field, *heading)):
        details['reason'] = 'controls-clipped'
        return details, safe, field, button
    x, y, r, b = rectangle(scroll)
    left, top, right, bottom = rectangle(field)
    bx, by, br, bb = rectangle(button)
    lx, ly, lr, lb = rectangle(next(n for n in nodes if n.get('text') == labels[-1]))
    if not (x <= left < right <= r and x <= bx <= lx < lr <= br <= r and y <= top < bottom <= by <= ly < lb <= bb <= b
            and all(n in scroll and y <= rectangle(n)[1] < rectangle(n)[3] <= top for n in heading)):
        details['reason'] = 'controls-clipped'
    elif (scroll.get('enabled') != 'true' or not details['fieldInteractive'] or button.get('enabled') != ('true' if filled else 'false')
          or (filled and not actionable(button))):
        details['reason'] = 'not-interactive'
    elif field.get('text') != (origin if filled else '') or (filled and HINT in texts):
        details['reason'] = 'address-not-settled'
    else:
        details['reason'] = 'ready'
    return details, safe, field, button


# Reviewed static, non-input RGBA regions of API 35 pilot 49233849038 frame 00.
# Every retained pixel must match independently of the accessibility tree.
MARK = '66dd09fd02a72d81a427499b353fd5f840af031f5e5a3ed7d89935c66b6cf79b'
CONNECT_HEADER = '6fcdfbf81594aba685bffb8eaec8b0a77e32e9c300f6cae9c37a85b1273542ab'
CTA = '1bd33cd55d4b42de5b6abdcccb9a0124daf8e9103fca243d93520d59871b660a'
STRIDE, HEIGHT = 1080 * 4, 1200


def masked_pixels(pixels, button):
    safe = bytearray(STRIDE * HEIGHT)

    def copy_if(x, y, right, bottom, approved):
        spans = [(i * STRIDE + x * 4, i * STRIDE + right * 4) for i in range(y, bottom)]
        data = b''.join(pixels[a:b] for a, b in spans)
        if not approved(data):
            return False
        for a, b in spans:
            safe[a:b] = pixels[a:b]
        return True

    if not copy_if(63, 240, 1017, 753, lambda p: sha256(p).hexdigest() == CONNECT_HEADER):
        if not copy_if(63, 240, 1017, 375, lambda p: sha256(p).hexdigest() == MARK):
            return None
    if button is not None:
        x, y, r, b = rectangle(button)
        if b > HEIGHT or y < 753 or b - y < 60 or r - x < 600:
            return None
        if (button.get('enabled') == 'true' and (x, y, r, b) == (63, 926, 1017, 1052)
                and copy_if(x, y, r, b, lambda p: sha256(p).hexdigest() == CTA)):
            return safe
        color = b'\x20\x20\x20\xff' if button.get('enabled') == 'true' else b'\xf0\xf0\xf0\xff'
        for edge in (x + 40, r - 240):
            if not copy_if(edge, y + 24, edge + 200, b - 24, lambda p: p == color * (len(p) // 4)):
                return None
    return safe


def chunk(kind, data):
    return struct.pack('!I', len(data)) + kind + data + struct.pack('!I', zlib.crc32(kind + data))


PREFIX = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('!2I5B', 1080, HEIGHT, 8, 6, 0, 0, 0))
END = chunk(b'IEND', b'')


def connect_png(raw, button):
    # API 35 screencap without -p: width, height, RGBA_8888, dataspace, then packed rows.
    if len(raw) != STRIDE * 2400 + 16 or struct.unpack_from('<3I', raw) != (1080, 2400, 1):
        return None
    safe = masked_pixels(memoryview(raw)[16:], button)
    if safe is None:
        return None
    rows = b''.join(b'\0' + safe[i:i + STRIDE] for i in range(0, len(safe), STRIDE))
    return PREFIX + chunk(b'IDAT', zlib.compress(rows)) + END


def valid_connect_png(png, button):
    if not png or not png.startswith(PREFIX) or not png.endswith(END) or len(png) > 512000:
        return False
    body = png[len(PREFIX):-len(END)]
    data = body[8:-4]
    if body != chunk(b'IDAT', data):
        return False
    limit = (STRIDE + 1) * HEIGHT
    decoder = zlib.decompressobj()
    try:
        rows = decoder.decompress(data, limit + 1)
    except zlib.error:
        return False
    if len(rows) != limit or not decoder.eof or decoder.unused_data or any(rows[::STRIDE + 1]):
        return False
    pixels = b''.join(rows[i+1:i+1+STRIDE] for i in range(0, limit, STRIDE + 1))
    return masked_pixels(pixels, button) == pixels


# API 35: Configuration.resourceQualifierString vs Configuration.toString/LocaleList.
# No properties, saved settings or app resources are system-configuration observations.
TAGS = r'(?:en|zh|es|fr|de|ja|ko|pt|it|ru|ar|hi|sr|fil|yue|und)'
SCRIPT = r'(?:Hans|Hant|Latn|Cyrl|Arab|Deva)'
REGION = r'(?:US|CN|TW|HK|SG|GB|AU|CA|JP|FR|DE|ES|MX|BR|RS|RU|IN|KR|IT|PH|MO|419)'


def language_record(raw, kind):
    result = dict(status='unparsed', tags=[], prefix='none')
    if kind == 'am':
        rows = re.findall(r'(?m)^\s*config:[ \t]*([^\n]*)$', raw)
        if len(rows) != 1:
            return result
        match = re.fullmatch(r'(mcc[0-9]{1,3}-)?(mnc[0-9]{1,5}-)?(.+?)-(?:neuter-|feminine-|masculine-)?'
                             r'(?:ldltr|ldrtl|sw[0-9]+dp)(?:-[a-zA-Z0-9]+)*-v35', rows[0])
        if not match or (match[2] and not match[1]):
            return result
        result['prefix'] = 'mcc-mnc' if match[2] else 'mcc' if match[1] else 'none'
        value = match[3]
    elif kind == 'wm':
        rows = re.findall(r'(?m)^\s*mGlobalConfiguration=([^\n]*)$', raw)
        if len(rows) != 1:
            return result
        match = re.fullmatch(r'\{[0-9.]+ (?:[0-9]{1,3}|\?)mcc(?:[0-9]{1,5}|\?)mnc \[([^\]]+)\] .+\}', rows[0])
        if not match:
            return result
        value = match[1]
    else:
        match = re.fullmatch(r'Locales for dev\.bangent\.app for user 0 are \[([^\]]*)\]', raw)
        if not match:
            return result
        value = match[1]
        if not value:
            return dict(result, status='default')
    tags = []
    for item in value.split(','):
        if kind == 'wm':
            match = re.fullmatch(fr'({TAGS})(?:_({REGION})|_)?(?:_#({SCRIPT}))?', item)
            if not match or item.endswith('_'):
                return result
            tag = '-'.join(x for x in (match[1], match[3], match[2]) if x)
        elif kind == 'am':
            if re.fullmatch(fr'b\+{TAGS}(?:\+{SCRIPT})?(?:\+{REGION})?', item):
                tag = item[2:].replace('+', '-')
            elif re.fullmatch(fr'[a-z]{{2}}(?:-r[A-Z]{{2}})?', item):
                tag = item.replace('-r', '-')
            else:
                return result
        else:
            tag = item
        if not known_tag(tag) or tag in tags or len(tags) >= 8:
            return result
        tags.append(tag)
    return dict(result, status='parsed', tags=tags)


def known_tag(tag):
    return isinstance(tag, str) and re.fullmatch(fr'{TAGS}(?:-{SCRIPT})?(?:-{REGION})?', tag) and not tag.startswith('und')


def locale_summary(sources):
    am, wm, app = (sources[key] for key in ('am', 'wm', 'app'))
    primary = lambda record: record['tags'][0].split('-')[0] if record['tags'] else 'unknown'
    system = primary(am) if am['tags'] == wm['tags'] else 'conflict'
    override = 'default' if app['status'] == 'default' else primary(app)
    return dict(systemLanguage=system, appLocaleOverride=override, sources=sources)


def locale_matches(record, language):
    sources = record['sources']
    if set(sources) != {'am', 'wm', 'app'} or record != locale_summary(sources):
        return False
    for source, row in sources.items():
        tags = row['tags']
        if (set(row) != {'tags', 'status', 'prefix'} or not isinstance(tags, list)
                or (row['prefix'] != 'none' and not (source == 'am' and row['prefix'] in ('mcc', 'mcc-mnc')))
                or not (source == 'app' and row['status'] == 'default' and not tags
                        or row['status'] == 'parsed' and 1 <= len(tags) <= 8 and all(map(known_tag, tags)) and len(set(tags)) == len(tags))):
            return False
    system, override = record['systemLanguage'], record['appLocaleOverride']
    return system in ('en', 'zh') and language in ('en', 'zh') and language == (system if override == 'default' else override)


# Coordinates in WindowManager and the input dispatcher are [left, top, right, bottom).
SCREEN = [0, 0, 1080, 2400]
BOX = r'\[(-?[0-9]{1,5}),(-?[0-9]{1,5})\]\[(-?[0-9]{1,5}),(-?[0-9]{1,5})\]'
TYPES = set('''BASE_APPLICATION APPLICATION APPLICATION_STARTING DRAWN_APPLICATION APPLICATION_PANEL APPLICATION_MEDIA
    APPLICATION_SUB_PANEL APPLICATION_ABOVE_SUB_PANEL APPLICATION_ATTACHED_DIALOG APPLICATION_MEDIA_OVERLAY
    STATUS_BAR SEARCH_BAR PHONE SYSTEM_ALERT KEYGUARD TOAST SYSTEM_OVERLAY PRIORITY_PHONE SYSTEM_DIALOG KEYGUARD_DIALOG
    SYSTEM_ERROR INPUT_METHOD INPUT_METHOD_DIALOG WALLPAPER STATUS_BAR_PANEL SECURE_SYSTEM_OVERLAY DRAG STATUS_BAR_SUB_PANEL
    POINTER NAVIGATION_BAR VOLUME_OVERLAY BOOT_PROGRESS INPUT_CONSUMER NAVIGATION_BAR_PANEL DISPLAY_OVERLAY MAGNIFICATION_OVERLAY
    PRESENTATION PRIVATE_PRESENTATION VOICE_INTERACTION ACCESSIBILITY_OVERLAY VOICE_INTERACTION_STARTING DOCK_DIVIDER QS_DIALOG
    SCREENSHOT APPLICATION_OVERLAY ACCESSIBILITY_MAGNIFICATION_OVERLAY NOTIFICATION_SHADE STATUS_BAR_ADDITIONAL'''.split())
INPUT_FLAGS = set('''NO_INPUT_CHANNEL NOT_VISIBLE NOT_FOCUSABLE NOT_TOUCHABLE PREVENT_SPLITTING DUPLICATE_TOUCH_TO_WALLPAPER
    IS_WALLPAPER PAUSE_DISPATCHING TRUSTED_OVERLAY WATCH_OUTSIDE_TOUCH SLIPPERY DISABLE_USER_ACTIVITY DROP_INPUT
    DROP_INPUT_IF_OBSCURED SPY INTERCEPTS_STYLUS GLOBAL_STYLUS_BLOCKS_TOUCH SENSITIVE_FOR_PRIVACY'''.split())


def one(pattern, text, label='field'):
    matches = list(re.finditer(pattern, text, re.M))
    if len(matches) != 1:
        raise LookupError(label)
    return matches[0]


def wm_windows(raw, result):
    focus = one(r'^ *mCurrentFocus=Window\{([a-f0-9]{1,8}) u0 ([^}\n]+)\}$', raw, 'focus')
    main = ('dev.bangent.app/dev.bangent.app.MainActivity', 'dev.bangent.app/.MainActivity')
    result['focus'] = 'main' if focus[2] in main else 'other'
    result['display'] = int(one(r'^ *mTopFocusedDisplayId=([0-9]{1,4})$', raw)[1])
    start = one(r'^WINDOW MANAGER WINDOWS \(dumpsys window windows\)$', raw).end()
    end = one(r'^ *mGlobalConfiguration=', raw).start()
    section = raw[start:end]
    blocks = list(re.finditer(r'^  Window #', section, re.M))
    names = {}
    for pos, block in enumerate(blocks):
        body = section[block.end():blocks[pos+1].start() if pos+1 < len(blocks) else None]
        body = re.split(r'\n  [^ \n]', body, maxsplit=1)[0]
        header = one(r'^([0-9]{1,3}) Window\{([a-f0-9]{1,8}) u0 ([^}\n]+)\}:$', body, 'header')
        name = header[2] + ' ' + header[3]
        if int(header[1]) != pos or name in names:
            raise ValueError()
        display = one(r'^ +mDisplayId=([0-9]{1,4}) .*?mSession=Session\{[a-f0-9]+ ([0-9]{1,8}):', body, 'session')
        owner = one(r'^ +mOwnerUid=([0-9]{1,9}) .*? package=(\S+)', body, 'owner')
        kind = one(r'^ +mAttrs=.*? ty=([A-Z_]+)\b', body, 'type')[1]
        frame = list(map(int, one(r'^ +Frames: .*? frame=' + BOX + r' ', body, 'frame').groups()))
        row = dict(z=pos, id=int(header[2], 16), display=int(display[1]), pid=int(display[2]), uid=int(owner[1]), frame=frame,
                   kind=kind if kind in TYPES else 'unknown', focused=header.groups()[1:] == focus.groups(),
                   main=header[3] in main and owner[2] == 'dev.bangent.app',
                   visible=one(r'^ +isVisible=(true|false)$', body)[1] == 'true',
                   onScreen=one(r'^ +isOnScreen=(true|false)$', body)[1] == 'true',
                   surface=one(r'^ +mHasSurface=(true|false) ', body)[1] == 'true', layer=None)
        result['windows'].append(row)
        names[name] = row
    return names


def input_windows(raw, result, names):
    data = raw[one(r'^Input Dispatcher State:$', raw).end():].split('\nInput Dispatcher State at time of last ANR:', 1)[0]
    focus = one(r"^ +FocusedWindows:\n +displayId=0, name='([^\n]+)'\n +FocusRequests:", data, 'focus')[1]
    channel = one(r"^ +[0-9]+: channelName='" + re.escape(focus) + r" \(server\)', status=(\w+), monitor=(\w+), responsive=(\w+)$", data, 'channel')
    result['dispatch'] = dict(enabled=one(r'^ +DispatchEnabled: (true|false)$', data)[1] == 'true',
                              frozen=one(r'^ +DispatchFrozen: (true|false)$', data)[1] == 'true',
                              display=int(one(r'^ +FocusedDisplayId: ([0-9]{1,4})$', data)[1]),
                              responsive=channel.groups() == ('NORMAL', 'false', 'true'))
    start = one(r'^ +Display: 0\n +logicalSize=([0-9]{1,5})x([0-9]{1,5})\n +transform \(ROT_0\) \(IDENTITY\)\n +Windows:\n', data, 'geometry')
    result['size'] = list(map(int, start.groups()))
    end = one(r'^ +Global (?:monitors on display 0|Monitors):', data).start()
    section = data[start.end():end]
    if len(re.findall(r'^ +Display: ', data[:end], re.M)) != 1:
        raise ValueError()
    for line in section.splitlines():
        if line.lstrip().startswith('transform '):
            if not result['inputs'] or 'identity' in result['inputs'][-1]:
                raise ValueError()
            result['inputs'][-1]['identity'] = line.strip() == 'transform (ROT_0) (IDENTITY)'
            continue
        if re.fullmatch(r' +-?[0-9.]+ +-?[0-9.]+ +-?[0-9.]+', line):
            continue
        m = one(r'^ +([0-9]+): name=(.*?), id=(-?[0-9]{1,10}), displayId=([0-9]{1,4}), inputConfig=([^,]*), '
                r'alpha=(0|1|0\.[0-9]+|[0-9.]+e-\d+), frame=(' + BOX + r'), globalScale=([^,]*), '
                r'applicationInfo.name=.*?, applicationInfo.token=[^,]*, touchableRegion=(.*?), ownerPid=(-?[0-9]{1,8}), '
                r'ownerUid=([0-9]{1,10}), dispatchingTimeout=\d+ms, token=[^,]+, touchOcclusionMode=\w+(?:, canOccludePresentation)?$', line, 'handle')
        flags = [] if m[5] == '0x0' else m[5].split(' | ')
        if int(m[1]) != len(result['inputs']) or not set(flags) <= INPUT_FLAGS or len(set(flags)) != len(flags):
            raise ValueError()
        region = [] if m[13] == '<empty>' else [list(map(int, one('^' + BOX + '$', part).groups())) for part in m[13].split('|')]
        row = dict(z=int(m[1]), id=int(m[3]), display=int(m[4]), flags=flags, alpha=float(m[6]),
                   frame=list(map(int, m.groups()[7:11])), unitScale=m[12] == '1', touch=region,
                   pid=int(m[14]), uid=int(m[15]), focused=m[2] == focus)
        result['inputs'].append(row)
        if m[2] in names:
            window = names[m[2]]
            if window['layer'] is not None:
                raise ValueError()
            window['layer'] = row['id']


def composition(raw, result):
    # LayerSnapshot::operator<< emits transformed bounds as x, y, BOTTOM, RIGHT.
    start = one(r'^Composition list\nLayerStack=0\n', raw, 'stack').end()
    middle = one(r'^Input list\nLayerStack=0\n', raw, 'input-stack')
    end = one(r'^Layer Hierarchy$', raw, 'end').start()
    sections = (raw[start:middle.start()], raw[middle.end():end])
    if re.search('(?m)^LayerStack=', sections[1]):
        raise ValueError()
    # The non-interesting tail can include hidden snapshots on unassigned stacks.
    active, *tail = re.split(r'(?m)^LayerStack=\d+$', sections[0])
    if any(len(re.findall(r'^  Layer ', part, re.M)) != len(re.findall(r'^    invisible reason=', part, re.M)) for part in tail):
        raise ValueError()
    seen = {}
    for i, section in enumerate((active, sections[1])):
        blocks = re.split(r'(?m)^  Layer ', section)
        if blocks[0].strip() or len(blocks) < 2 or len(blocks)-1 != len(re.findall(r'^    (?:in)?visible reason=', section, re.M)):
            raise ValueError()
        for body in blocks[1:]:
            idx = int(one(r'^\[([0-9]{1,10})\] [^\n]+$', body, 'layer')[1])
            if i:
                if seen.get(idx) != body.strip():
                    raise ValueError()
                result['inputOrder'].append(idx)
                continue
            if idx in seen:
                raise ValueError()
            seen[idx] = body.strip()
            state = one(r'^    (visible|invisible) reason=(.*)$', body)
            if state[1] == 'invisible':
                continue
            if re.search(r'shadowSettings|backgroundBlurRadius|blurRegions', state[2]):
                raise LookupError('effect')
            bounds = one(r'^    bounds=\{(-?\d{1,5}),(-?\d{1,5}),(-?\d{1,5}),(-?\d{1,5})\}', body, 'bounds')
            left, top, bottom, right = map(int, bounds.groups())
            result['drawing'].append(dict(id=idx, frame=[left, top, right, bottom], buffer=' buffer=' in state[2]))


def window_record(wm, inputs, layers):
    record = dict(windows=[], inputs=[], drawing=[], inputOrder=[], issues=[])
    names = {}
    for label, parse in (('wm', lambda: wm_windows(wm, record)),
                         ('dispatcher', lambda: input_windows(inputs, record, names)),
                         ('composition', lambda: composition(layers, record))):
        try:
            parsed = parse()
            if label == 'wm':
                names = parsed
        except (ValueError, IndexError, KeyError):
            record['issues'].append(label + '-unparsed')
        except LookupError as missing:
            record['issues'].append(label + '-' + missing.args[0])
    return record


def connect_controls(field, button):
    return {role: list(rectangle(node)) for role, node in (('address', field), ('connect', button))
            if node is not None and rectangle(node)}


def overlaps(a, b):
    return max(a[0], b[0]) < min(a[2], b[2]) and max(a[1], b[1]) < min(a[3], b[3])


def contains(a, b):
    return a[0] <= b[0] < b[2] <= a[2] and a[1] <= b[1] < b[3] <= a[3]


def valid_box(box):
    return isinstance(box, list) and len(box) == 4 and all(type(x) is int and abs(x) <= 99999 for x in box)


def structured(row, integers, booleans, other):
    return (set(row) == set((integers + ' ' + booleans + ' ' + other).split())
            and all(type(row[key]) is int for key in integers.split())
            and all(type(row[key]) is bool for key in booleans.split()))


def visibility(record, controls, pid, keyboard):
    proof = dict(status='unknown', visual=[], intercept=[], occlusion=[], outOfReach=[])
    if record.get('focus') == 'other':
        return dict(proof, status='other')
    if (not structured(record, 'display', '', 'windows inputs drawing inputOrder issues focus size dispatch')
            or record['issues'] != [] or record.get('focus') != 'main' or record.get('display') != 0 or record.get('size') != SCREEN[2:]
            or not structured(record['dispatch'], 'display', 'enabled frozen responsive', '')
            or record.get('dispatch') != dict(enabled=True, frozen=False, display=0, responsive=True)):
        return proof
    windows, inputs, draws = record['windows'], record['inputs'], record['drawing']
    if (not all(structured(w, 'id z display pid uid', 'focused main visible onScreen surface', 'kind frame layer') for w in windows)
            or not all(structured(x, 'id z display pid uid', 'focused unitScale identity', 'flags alpha frame touch') for x in inputs)
            or not all(structured(x, 'id', 'buffer', 'frame') for x in draws)
            or len(set(w['id'] for w in windows)) != len(windows)):
        return proof
    by_id = {item['id']: item for item in inputs}
    order = record['inputOrder']
    linked = [w['layer'] for w in windows if w['layer'] is not None]
    if (not windows or not inputs or not draws or len(by_id) != len(inputs) or order != list(by_id)
            or len(set(linked)) != len(linked) or any(type(key) is not int for key in linked + order)
            or len(set(x['id'] for x in draws)) != len(draws)
            or len([x for x in windows if x['focused']]) != 1 or len([x for x in inputs if x['focused']]) != 1):
        return proof
    target = next(x for x in windows if x['focused'])
    handle = next(x for x in inputs if x['focused'])
    if (not target['main'] or target['kind'] != 'BASE_APPLICATION' or target['layer'] != handle['id']
            or not target['visible'] or target['uid'] <= 0 or str(target['pid']) != pid
            or target['frame'] != SCREEN or handle['frame'] != SCREEN
            or not handle['unitScale'] or not handle['identity'] or handle['alpha'] != 1
            or not set(handle['flags']) <= {'PREVENT_SPLITTING'}):
        return dict(proof, status='target-unproven')
    for pos, item in enumerate(inputs):
        if (item['z'] != pos or item['display'] != 0 or not isinstance(item['flags'], list) or not set(item['flags']) <= INPUT_FLAGS
                or not valid_box(item['frame']) or type(item['alpha']) is not float or not 0 <= item['alpha'] <= 1
                or not all(valid_box(box) and contains(box, box) for box in item['touch'])
                or ('SPY' in item['flags'] and 'TRUSTED_OVERLAY' not in item['flags'])):
            return proof
    above = []
    for pos, window in enumerate(windows):
        if (window['z'] != pos or window['display'] != 0 or window['kind'] not in TYPES or not valid_box(window['frame'])
                or window['visible'] != window['onScreen'] or window['visible'] and not window['surface']):
            return proof
        channel = by_id.get(window['layer'])
        if (window['layer'] is not None and channel is None) or window['visible'] and (not channel or not contains(window['frame'], window['frame'])):
            return dict(proof, status='unattributed')
        if not channel:
            continue
        if (any(window[k] != channel[k] for k in ('pid', 'uid', 'focused'))
                or window['visible'] == ('NOT_VISIBLE' in channel['flags'])
                or (pos < target['z']) != (channel['z'] < handle['z'])):
            return dict(proof, status='inconsistent')
        if pos < target['z'] and window['visible']:
            above.append(window)
    if any(w['kind'] == 'INPUT_METHOD' for w in above) != keyboard:
        return dict(proof, status='ime-inconsistent')
    # The actual app buffer (not just its focused input container) establishes visual Z.
    buffers = [layer for layer in draws if layer['buffer'] and layer['id'] in by_id
               and all(by_id[layer['id']][k] == target[k] for k in ('uid', 'pid'))]
    if len(buffers) != 1 or buffers[0]['frame'] != SCREEN:
        return dict(proof, status='buffer-unproven')
    app = buffers[0]
    if (handle['z'] - by_id[app['id']]['z'] not in (0, 1) or 'NOT_VISIBLE' in by_id[app['id']]['flags']
            or by_id[app['id']]['frame'] != SCREEN or by_id[app['id']]['alpha'] != 1):
        return dict(proof, status='buffer-unproven')
    draw_ids = {layer['id'] for layer in draws}
    if ([x['id'] for x in reversed(draws) if x['id'] in by_id] != [k for k in order if k in draw_ids]
            or any(k in draw_ids and 'NOT_VISIBLE' in by_id[k]['flags'] for k in order)
            or any(not valid_box(x['frame']) or not contains(x['frame'], x['frame']) for x in draws)):
        return dict(proof, status='inconsistent')
    proof['appBuffer'] = app['id']
    for name, box in controls.items():
        if not valid_box(box) or not contains(SCREEN, box) or not any(contains(part, box) for part in handle['touch']):
            proof['outOfReach'].append(name)
            continue
        for layer in draws[draws.index(app)+1:]:
            if overlaps(layer['frame'], box):
                proof['visual'].append([name, layer['id']])
        for window in above:
            if overlaps(window['frame'], box):
                proof['visual'].append([name, window['layer']])
        for item in inputs[:handle['z']]:
            flags = item['flags']
            if 'NOT_VISIBLE' in flags:
                continue
            if 'NOT_TOUCHABLE' not in flags and 'SPY' not in flags and any(overlaps(box, part) for part in item['touch']):
                proof['intercept'].append([name, item['id']])
            if ('TRUSTED_OVERLAY' not in flags and item['uid'] != handle['uid'] and overlaps(box, item['frame'])
                    and (item['alpha'] > 0 or 'NOT_TOUCHABLE' not in flags)):
                proof['occlusion'].append([name, item['id']])
    if not controls:
        return dict(proof, status='no-controls')
    blocked = any(proof[key] for key in ('visual', 'intercept', 'occlusion', 'outOfReach'))
    return dict(proof, status='blocked' if blocked else 'clear')


def redact(text, secrets=()):
    values = set()
    for secret in (*FIXTURE_LOGIN.values(), FAKE_KEY, *secrets,
                   *(v for k, v in os.environ.items() if SENSITIVE_NAME.search(k))):
        if secret:
            values.update((secret, quote(secret, safe=''), quote_plus(secret, safe=''),
                           json.dumps(secret)[1:-1], json.dumps(secret, ensure_ascii=False)[1:-1],
                           shlex.quote(secret), repr(secret)[1:-1]))
    for value in sorted(values, key=len, reverse=True):
        text = text.replace(value, REDACTED)
    text = URL_AUTH.sub(r'\1' + REDACTED + '@', text)
    text = HEADER.sub(r'\1: ' + REDACTED, text)
    return FIELD.sub(r'\1' + REDACTED, text)


def save_stream(source, path, secrets=()):
    source.seek(0)
    text = redact(source.read().decode(errors='replace'), secrets)
    path.write_text(text)
    return text


def capture(directory, stage, command):
    directory.mkdir(parents=True, exist_ok=True)
    started = monotonic()
    with (directory / f'{stage}.json').open('x') as status, tempfile.TemporaryFile() as stdout, tempfile.TemporaryFile() as stderr:
        try:
            rc = subprocess.run(command, stdout=stdout, stderr=stderr, check=False).returncode
        except OSError as failure:
            stderr.write(f'{type(failure).__name__}: {failure}\n'.encode())
            rc = 127
        # Reserve the status file before starting, so no invocation overwrites prior evidence.
        rc = 128 - rc if rc < 0 else rc
        streams = [('stdout', stdout, sys.stdout), ('stderr', stderr, sys.stderr)]
        for name, raw, console in streams:
            text = save_stream(raw, directory / f'{stage}.{name}.log')
            console.write(text)
            console.flush()
        record = dict(command=redact(shlex.join(command)), exit=rc, elapsedSeconds=round(monotonic() - started, 3))
        print(json.dumps(record), file=status)
    print(f'{stage}: exit={rc} elapsed={record["elapsedSeconds"]}s', flush=True)
    return rc


if __name__ == '__main__':
    raise SystemExit(capture(Path(sys.argv[1]), sys.argv[2], sys.argv[3:]))
