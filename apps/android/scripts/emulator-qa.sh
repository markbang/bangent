#!/usr/bin/env bash
set -euo pipefail

mode="${1:-}"
out_dir="${QA_OUT_DIR:-${RUNNER_TEMP:-/tmp}/android-emulator-qa}"
mkdir -p "$out_dir"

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

case "$mode" in
  e2e)
    shot_dir="${out_dir}/screenshots"
    mkdir -p "$shot_dir"

    (
      cd apps/android
      ./gradlew :app:installDebug :app:installDebugAndroidTest --no-daemon
    )

    prepare_device
    adb shell settings put global window_animation_scale 0.0 || true
    adb shell settings put global transition_animation_scale 0.0 || true
    adb shell settings put global animator_duration_scale 0.0 || true
    adb logcat -c || true
    adb shell rm -rf /sdcard/Android/data/dev.bangent.app/files/qa-screenshots /sdcard/Download/bangent-qa || true

    set +e
    adb shell am instrument -w \
      -e class dev.bangent.app.qa.BangentEmulatorE2eTest,dev.bangent.app.qa.BangentTopLevelTabsTest \
      dev.bangent.app.test/androidx.test.runner.AndroidJUnitRunner | tee "${out_dir}/e2e-instrument.log"
    instr_exit=$?
    set -e

    adb logcat -d > "${out_dir}/logcat-e2e.txt" || true
    adb pull /sdcard/Android/data/dev.bangent.app/files/qa-screenshots/. "$shot_dir/" || true
    if [ -z "$(ls -A "$shot_dir" 2>/dev/null)" ]; then
      adb pull /sdcard/Download/bangent-qa/. "$shot_dir/" || true
    fi
    ls -lh "$shot_dir" || true

    if [ "$instr_exit" -ne 0 ] || grep -qE "FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed" "${out_dir}/e2e-instrument.log" || ! grep -q "OK (2 tests)" "${out_dir}/e2e-instrument.log"; then
      echo "::error::E2E instrumentation test failed"
      exit 1
    fi
    ;;

  reading)
    mkdir -p "${out_dir}/reading"
    git rev-parse HEAD > "${out_dir}/reading/qa-head.txt"
    receiver_dir="$(mktemp -d)"
    trap 'rm -rf "$receiver_dir"' EXIT
    bash apps/android/scripts/share-receiver/build.sh "$receiver_dir/receiver.apk"
    timeout 9m python3 apps/android/scripts/reading-qa.py "$out_dir" --receiver "$receiver_dir/receiver.apk" 2>&1 | tee "${out_dir}/reading/reading-qa.log"
    ;;

  m3e)
    (
      cd apps/android
      ./gradlew :app:installDebug :app:installDebugAndroidTest --no-daemon
    )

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

  *)
    echo "Usage: $0 <e2e|reading|m3e>" >&2
    exit 2
    ;;
esac
