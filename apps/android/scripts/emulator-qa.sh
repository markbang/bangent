#!/usr/bin/env bash
set -euo pipefail

mode="${1:-}"
out_dir="${QA_OUT_DIR:-${RUNNER_TEMP:-/tmp}/android-emulator-qa}"
mkdir -p "$out_dir"

verify_device_apks() {
  local leg="$1" serial api user avd head pkg host paths device_path host_hash device_hash
  local -a packages=(dev.bangent.app dev.bangent.app.test)
  local root=apps/android/app/build/outputs/apk
  local -a apks=("$root/debug/app-debug.apk" "$root/androidTest/debug/app-debug-androidTest.apk")
  serial=$(adb get-serialno | tr -d '\r') || return 1
  if [[ ! "$serial" =~ ^emulator-[0-9]+$ ]]; then
    echo "::error::APK provenance requires a disposable API 35 emulator, not '$serial'"
    return 1
  fi
  export ANDROID_SERIAL="$serial"
  api=$(adb shell getprop ro.build.version.sdk | tr -d '\r') || return 1
  user=$(adb shell am get-current-user | tr -d '\r') || return 1
  if [[ "$api" != 35 || "$user" != 0 ]]; then
    echo "::error::APK provenance requires API 35 and user 0, not API '$api' user '$user'"
    return 1
  fi
  avd=$(adb emu avd name | tr -d '\r') || return 1
  avd=${avd%%$'\n'*}
  head=$(git rev-parse HEAD) || return 1
  printf 'checkout\t%s\nserial\t%s\navd\t%s\napi\t%s\nuser\t%s\n' "$head" "$serial" "$avd" "$api" "$user"
  if [[ "$avd" != "bangent_qa_api35_$leg" ]]; then
    echo "::error::Expected this leg's disposable AVD, bangent_qa_api35_$leg, not '$avd'"
    return 1
  fi
  local i
  for i in "${!packages[@]}"; do
    pkg=${packages[i]}
    host=${apks[i]}
    if [[ ! -s "$host" ]]; then
      echo "::error::Missing assembled APK: $host"
      return 1
    fi
    host_hash=$(sha256sum "$host") || return 1
    host_hash=${host_hash%% *}
    printf 'install\t%s\t%s\t%s\n' "$pkg" "$host" "$host_hash"
    adb install --no-streaming -r -t "$host" || return 1
    paths=$(adb shell pm path --user 0 "$pkg" | tr -d '\r') || return 1
    if [[ ! "$paths" =~ ^package:(/data/app/[a-zA-Z0-9_+=~./-]+/base\.apk)$ ]]; then
      echo "::error::Expected one installed base APK for $pkg; pm path returned '$paths'"
      return 1
    fi
    device_path=${BASH_REMATCH[1]}
    # Hash the bytes from the package manager's installed path, not a staging copy.
    device_hash=$(adb exec-out cat "$device_path" | sha256sum) || return 1
    device_hash=${device_hash%% *}
    printf 'compare\t%s\t%s\t%s\t%s\t%s\n' "$pkg" "$host" "$host_hash" "$device_path" "$device_hash"
    if [[ "$host_hash" != "$device_hash" ]]; then
      echo "::error::Installed APK differs from the checkout artifact for $pkg"
      return 1
    fi
  done
  printf 'verified\t%s\n' "$head"
}

run_with_verified_apks() {
  local leg="$1" dir="$out_dir/apk-provenance" serial
  mkdir -p "$dir"
  if ! verify_device_apks "$leg" > "$dir/$leg.tsv" 2>&1; then
    cat "$dir/$leg.tsv"
    echo "::error::$leg APK provenance failed; no behavior tests were started"
    exit 1
  fi
  cat "$dir/$leg.tsv"
  serial=$(awk -F '\t' '$1 == "serial" { print $2 }' "$dir/$leg.tsv")
  export ANDROID_SERIAL="$serial"
}

dismiss_system_dialogs() {
  adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS >/dev/null 2>&1 || true
  for _ in 1 2 3; do
    win_dump="$(adb shell dumpsys window windows 2>/dev/null || adb shell dumpsys window 2>/dev/null || true)"
    if ! printf '%s' "$win_dump" | grep -qE "Application Not Responding|Application Error"; then
      break
    fi
    offending="$(printf '%s\n' "$win_dump" | grep -oE "Application Not Responding: [A-Za-z0-9._]+" | awk '{print $NF}' | sort -u || true)"
    for pkg in $offending; do
      if [ -n "$pkg" ] && [ "$pkg" != "dev.bangent.app" ] && [ "$pkg" != "android" ]; then
        adb shell am force-stop "$pkg" >/dev/null 2>&1 || true
      fi
    done
    adb shell am broadcast -a android.intent.action.CLOSE_SYSTEM_DIALOGS >/dev/null 2>&1 || true
    if adb shell dumpsys window 2>/dev/null | grep -qE "Application Not Responding|Application Error"; then
      adb shell uiautomator dump /data/local/tmp/qa-uidump.xml >/dev/null 2>&1 || true
      bounds="$(adb shell cat /data/local/tmp/qa-uidump.xml 2>/dev/null | grep -oE 'resource-id="android:id/(aerr_close|aerr_wait|button1)"[^>]*bounds="\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]"' | head -n 1 | grep -oE '\[[0-9]+,[0-9]+\]\[[0-9]+,[0-9]+\]' || true)"
      if [ -n "$bounds" ]; then
        coords="$(printf '%s' "$bounds" | tr -cs '0-9' ' ' | awk '{printf "%d %d", ($1+$3)/2, ($2+$4)/2}')"
        if [ -n "$coords" ]; then
          # shellcheck disable=SC2086
          adb shell input tap $coords >/dev/null 2>&1 || true
        fi
      fi
      adb shell rm -f /data/local/tmp/qa-uidump.xml >/dev/null 2>&1 || true
    fi
    sleep 1
  done
}

prepare_device() {
  adb wait-for-device
  for _ in $(seq 1 60); do
    if [ "$(adb shell getprop sys.boot_completed 2>/dev/null | tr -d '\r')" = "1" ]; then
      break
    fi
    sleep 1
  done

  adb shell settings put global hide_error_dialogs 1 || true
  adb shell settings put global show_first_crash_dialog 0 || true
  adb shell settings put secure anr_show_background 0 || true
  adb shell settings put secure show_ime_with_hard_keyboard 1 || true
  adb shell settings put global stay_on_while_plugged_in 7 || true
  adb shell input keyevent KEYCODE_WAKEUP || true
  adb shell wm dismiss-keyguard || true
  dismiss_system_dialogs
}

run_tabs_journey() {
  local name="$1" scale="$2" dir="$out_dir/tabs/$1"
  local remote="/sdcard/bangent-tabs-${name}.mp4" pid_file="/data/local/tmp/bangent-tabs-screenrecord.pid"
  local png_dir=/sdcard/Android/data/dev.bangent.app/files/qa-screenshots
  local key rec_pid instr_exit=0 duration trim_start trim_length
  mkdir -p "$dir" || return 1
  for key in "${animation_keys[@]}"; do
    adb shell settings put global "$key" "$scale" || return 1
  done
  adb logcat -c || return 1
  adb shell "rm -f '$remote' '$pid_file' '$png_dir'/tabs-*.png" || return 1
  adb shell "echo \$\$ > '$pid_file'; log -t BangentTabsQa recording-start; exec screenrecord --bit-rate 2000000 --time-limit 85 '$remote'" > "$dir/screenrecord.log" 2>&1 &
  rec_pid=$!

  timeout 75s adb shell am instrument -w \
    -e class 'dev.bangent.app.qa.BangentTopLevelTabsTest#deviceGestureImeAndLocalizedBars' \
    -e tabsMotionScale "$scale" \
    dev.bangent.app.test/androidx.test.runner.AndroidJUnitRunner | tee "$dir/instrument.log" || instr_exit=$?

  adb shell "if [ -s '$pid_file' ]; then kill -2 \$(cat '$pid_file'); fi" >> "$dir/screenrecord.log" 2>&1 || true
  wait "$rec_pid" || true
  adb logcat -d -v epoch -s BangentTabsQa:I > "$dir/actions.log" || return 1
  adb pull "$remote" "$dir/raw.mp4" >> "$dir/screenrecord.log" 2>&1 || true
  adb shell "rm -f '$remote' '$pid_file'" || true
  if [ "$name" = motion-on ]; then
    for shot in en-light-chats en-light-settings search-ime scroll-before scroll-after-edge detail-no-tab zh-dark-settings zh-dark-chats; do
      adb pull "$png_dir/tabs-$shot.png" "$dir/$shot.png" >> "$dir/screenrecord.log" 2>&1 || true
    done
  fi

  if [ "$instr_exit" -ne 0 ] || grep -qE 'FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed' "$dir/instrument.log" || ! grep -q 'OK (1 test)' "$dir/instrument.log"; then
    echo "::error::Tabs $name device journey failed (instrument exit $instr_exit); inspect $dir/instrument.log and actions.log"
    return 1
  fi
  duration=$(ffprobe -v error -show_entries format=duration -of csv=p=0 "$dir/raw.mp4") || return 1
  if ! read -r trim_start trim_length < <(awk -v duration="$duration" '
    /BangentTabsQa: recording-start$/ { recording = $1 }
    /BangentTabsQa: motion-start$/ { start = $1 }
    /BangentTabsQa: settings-tap$/ { tapped = $1 }
    /BangentTabsQa: settings-visible / && tapped && !swiped { settings = $1 }
    /BangentTabsQa: edge-swipe / && start && !swiped { swiped = $1 }
    /BangentTabsQa: edge-return / { returned = $1 }
    /BangentTabsQa: motion-end$/ { end = $1 }
    END {
      if (!(recording && recording < start && start < tapped && tapped < settings && settings <= swiped && swiped < returned && returned <= end && end - recording < duration)) exit 1
      printf "%.3f %.3f\n", (start - recording > 0.8 ? start - recording - 0.8 : 0), end - start + 1.6
    }
  ' "$dir/actions.log"); then
    echo "::error::Tabs $name recording did not cover the complete Settings tap and edge return; inspect $dir/actions.log and raw.mp4"
    return 1
  fi
  ffmpeg -y -v error -ss "$trim_start" -i "$dir/raw.mp4" -t "$trim_length" \
    -vf 'scale=540:-2,fps=30' -c:v libx264 -crf 23 -movflags +faststart "$dir/chats-settings-edge-back.mp4" || return 1
  printf 'clip_start_sec=%s\nclip_length_sec=%s\n' "$trim_start" "$trim_length" > "$dir/clip-timing.txt"
  rm -f "$dir/raw.mp4"
}

run_tabs_qa() (
  animation_keys=(window_animation_scale transition_animation_scale animator_duration_scale)
  original_scales=()
  local overlay= gesture_overlay=com.android.internal.systemui.navbar.gestural original_ime current_nav configured_nav key failed=0
  if [ "$(adb shell getprop ro.build.version.sdk | tr -d '\r')" != 35 ] || [ "$(adb shell am get-current-user | tr -d '\r')" != 0 ]; then
    echo '::error::Tabs QA needs a booted API 35 emulator (user 0) with both APKs installed'
    exit 1
  fi
  for key in "${animation_keys[@]}"; do
    original_scales+=("$(adb shell settings get global "$key" | tr -d '\r')")
  done
  original_ime=$(adb shell settings get secure show_ime_with_hard_keyboard | tr -d '\r')
  mkdir -p "$out_dir/tabs"
  git rev-parse HEAD > "$out_dir/tabs/qa-head.txt"
  current_nav=$(adb shell cmd overlay lookup --user 0 android android:integer/config_navBarInteractionMode | tr -d '\r')
  printf 'frameworkNavigationModeBefore=%s\n' "$current_nav" > "$out_dir/tabs/navigation.log"
  case "$current_nav" in
    2) ;;
    0|1)
      overlay=$(adb shell cmd overlay list --user 0 android | tr -d '\r' | sed -nE 's/^\[x\] (com\.android\.internal\.systemui\.navbar\.(threebutton|twobutton))$/\1/p')
      if [[ "$overlay" == *$'\n'* ]]; then
        echo "::error::Cannot safely restore multiple active navigation overlays"
        exit 1
      fi
      ;;
    *) echo "::error::Cannot read the emulator's navigation mode: $current_nav"; exit 1 ;;
  esac
  restore_tabs_settings() {
    local original_exit=$? restore_failed=0 i
    for i in "${!animation_keys[@]}"; do
      if [ "${original_scales[i]}" = null ]; then
        adb shell settings delete global "${animation_keys[i]}" >/dev/null || restore_failed=1
      else
        adb shell settings put global "${animation_keys[i]}" "${original_scales[i]}" || restore_failed=1
      fi
    done
    if [ "$original_ime" = null ]; then
      adb shell settings delete secure show_ime_with_hard_keyboard >/dev/null || restore_failed=1
    else
      adb shell settings put secure show_ime_with_hard_keyboard "$original_ime" || restore_failed=1
    fi
    if [ "$current_nav" != 2 ]; then
      if [ -n "$overlay" ]; then
        adb shell cmd overlay enable-exclusive --user 0 --category "$overlay" || restore_failed=1
      else
        adb shell cmd overlay disable --user 0 "$gesture_overlay" || restore_failed=1
      fi
    fi
    if [ "$restore_failed" -ne 0 ]; then
      echo '::error::Could not restore the emulator settings after Tabs QA'
      exit 1
    fi
    exit "$original_exit"
  }
  trap restore_tabs_settings EXIT
  if [ "$current_nav" != 2 ]; then
    adb shell cmd overlay enable-exclusive --user 0 --category "$gesture_overlay"
  fi
  configured_nav=$(adb shell cmd overlay lookup --user 0 android android:integer/config_navBarInteractionMode | tr -d '\r')
  printf 'frameworkNavigationModeForJourney=%s\n' "$configured_nav" >> "$out_dir/tabs/navigation.log"
  if [ "$configured_nav" != 2 ]; then
    echo "::error::Tabs QA needs gesture navigation mode 2; got '$configured_nav' after overlay setup"
    exit 1
  fi
  adb shell settings put secure show_ime_with_hard_keyboard 1
  run_tabs_journey motion-on 1.0 || failed=1
  run_tabs_journey motion-off 0.0 || failed=1
  exit "$failed"
)

run_e2e_instrument() {
  local name="$1" classes="$2" expected="$3"
  local dir="$out_dir/e2e/$name" instr_exit=0 logs_exit=0
  mkdir -p "$dir" || return 1
  adb shell am force-stop dev.bangent.app || return 1
  adb shell am force-stop dev.bangent.app.test || return 1
  adb logcat -c || return 1

  timeout 180s adb shell am instrument -w -e class "$classes" \
    dev.bangent.app.test/androidx.test.runner.AndroidJUnitRunner | tee "$dir/instrument.log" || instr_exit=$?
  adb logcat -d -v threadtime -s BangentJourneyQa:I BangentTabsQa:I \
    | awk '/BangentJourneyQa: |BangentTabsQa: list-checkpoint/' > "$dir/actions.log" || logs_exit=$?
  cat "$dir/actions.log" || return 1

  if [ "$instr_exit" -ne 0 ] || grep -qE 'FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed' "$dir/instrument.log" || ! grep -qF "OK ($expected)" "$dir/instrument.log"; then
    echo "::error::E2E $name failed (instrument exit $instr_exit); inspect $dir/instrument.log and actions.log"
    return 1
  fi
  if [ "$logs_exit" -ne 0 ]; then
    echo "::error::E2E $name could not collect device log evidence in $dir/actions.log"
    return 1
  fi
}

case "$mode" in
  functional)
    run_with_verified_apks functional
    status=0
    bash "$0" e2e || status=1
    bash "$0" reading || status=1
    (
      bun install --frozen-lockfile &&
      python3 apps/android/scripts/resume-qa.py --smoke &&
      bash "$0" resume
    ) || status=1
    exit "$status"
    ;;

  motion)
    run_with_verified_apks motion
    status=0
    bash "$0" m3e || status=1
    bash "$0" tabs || status=1
    exit "$status"
    ;;

  e2e)
    prepare_device
    adb shell settings put global window_animation_scale 0.0
    adb shell settings put global transition_animation_scale 0.0
    adb shell settings put global animator_duration_scale 0.0

    git rev-parse HEAD > "$out_dir/e2e-head.txt"
    shot_dir="$out_dir/screenshots"
    png_dir=/sdcard/Android/data/dev.bangent.app/files/qa-screenshots
    mirror=/sdcard/Download/bangent-qa
    mkdir -p "$shot_dir"
    adb shell rm -rf "$png_dir" "$mirror"

    status=0
    run_e2e_instrument journey dev.bangent.app.qa.BangentEmulatorE2eTest '1 test' || status=1
    adb pull "$png_dir/." "$shot_dir/" || true
    if [ -z "$(ls -A "$shot_dir" 2>/dev/null)" ]; then
      adb pull "$mirror/." "$shot_dir/" || true
    fi
    if ! grep -qF 'step=reply-visibility replyDisplayed=true' "$out_dir/e2e/journey/actions.log"; then
      echo '::error::The full journey did not record the visible reply checkpoint'
      status=1
    fi

    # A crash in the full journey must not prevent the two original list assertions from running.
    tabs=dev.bangent.app.qa.BangentTopLevelTabsTest
    run_e2e_instrument list-position "$tabs#tabSwitchAndSystemBackKeepTheFilteredListAtItsPosition,$tabs#returnFromFilesKeepsTheTailPosition" \
      '2 tests' || status=1
    exit "$status"
    ;;

  reading)
    mkdir -p "${out_dir}/reading"
    git rev-parse HEAD > "${out_dir}/reading/qa-head.txt"
    receiver_dir="$(mktemp -d)"
    trap 'rm -rf "$receiver_dir"' EXIT
    bash apps/android/scripts/share-receiver/build.sh "$receiver_dir/receiver.apk"
    timeout 9m python3 apps/android/scripts/reading-qa.py "$out_dir" --receiver "$receiver_dir/receiver.apk" 2>&1 | tee "${out_dir}/reading/reading-qa.log"
    ;;

  resume)
    mkdir -p "${out_dir}/resume"
    git rev-parse HEAD > "${out_dir}/resume/qa-head.txt"
    timeout 9m python3 apps/android/scripts/resume-qa.py "${out_dir}/resume" 2>&1 | tee "${out_dir}/resume/resume-qa.log"
    ;;

  m3e)
    prepare_device
    adb shell settings put global window_animation_scale 1.0
    adb shell settings put global transition_animation_scale 1.0
    adb shell settings put global animator_duration_scale 1.0

    adb logcat -c || true
    adb shell rm -f /sdcard/bangent-m3e-motion.mp4 || true

    adb shell screenrecord --bit-rate 4000000 --time-limit 180 /sdcard/bangent-m3e-motion.mp4 &
    rec_pid=$!
    sleep 1
    adb shell log -t BangentHistoryQa screenrecord-start

    set +e
    adb shell am instrument -w \
      -e class dev.bangent.app.qa.BangentM3eMotionTest \
      dev.bangent.app.test/androidx.test.runner.AndroidJUnitRunner | tee "${out_dir}/m3e-instrument.log"
    instr_exit=$?
    set -e

    sleep 1
    adb shell 'pkill -2 screenrecord || kill -2 $(pidof screenrecord) || true'
    wait "$rec_pid" || true
    sleep 1

    adb logcat -d -v epoch > "${out_dir}/logcat-m3e.txt" || true
    adb pull /sdcard/bangent-m3e-motion.mp4 "${out_dir}/bangent-m3e-motion.mp4" || true
    ls -lh "${out_dir}/bangent-m3e-motion.mp4" || true

    if [ "$instr_exit" -ne 0 ] || grep -qE "FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed" "${out_dir}/m3e-instrument.log" || ! grep -q "OK (1 test)" "${out_dir}/m3e-instrument.log"; then
      echo "::error::M3E motion instrumentation test failed"
      exit 1
    fi
    ;;

  tabs)
    run_tabs_qa
    ;;

  *)
    echo "Usage: $0 <functional|motion|e2e|reading|resume|m3e|tabs>" >&2
    exit 2
    ;;
esac
