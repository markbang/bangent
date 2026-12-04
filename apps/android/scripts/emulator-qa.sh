#!/usr/bin/env bash
set -euo pipefail

mode="${1:-}"
out_dir="${QA_OUT_DIR:-${RUNNER_TEMP:-/tmp}/android-emulator-qa}"
mkdir -p "$out_dir"

case "$mode" in
  e2e)
    shot_dir="${out_dir}/screenshots"
    mkdir -p "$shot_dir"

    (
      cd apps/android
      ./gradlew :app:installDebug :app:installDebugAndroidTest --no-daemon
    )

    adb shell settings put secure show_ime_with_hard_keyboard 1 || true
    adb logcat -c || true
    adb shell rm -rf /sdcard/Android/data/dev.bangent.app/files/qa-screenshots /sdcard/Download/bangent-qa || true

    set +e
    adb shell am instrument -w \
      -e class dev.bangent.app.qa.BangentEmulatorE2eTest \
      dev.bangent.app.test/androidx.test.runner.AndroidJUnitRunner | tee "${out_dir}/e2e-instrument.log"
    instr_exit=$?
    set -e

    adb logcat -d > "${out_dir}/logcat-e2e.txt" || true
    adb pull /sdcard/Android/data/dev.bangent.app/files/qa-screenshots/. "$shot_dir/" || true
    if [ -z "$(ls -A "$shot_dir" 2>/dev/null)" ]; then
      adb pull /sdcard/Download/bangent-qa/. "$shot_dir/" || true
    fi
    ls -lh "$shot_dir" || true

    if [ "$instr_exit" -ne 0 ] || grep -qE "FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed" "${out_dir}/e2e-instrument.log" || ! grep -q "OK (1 test)" "${out_dir}/e2e-instrument.log"; then
      echo "::error::E2E instrumentation test failed"
      exit 1
    fi
    ;;

  m3e)
    adb shell settings put global window_animation_scale 1.0
    adb shell settings put global transition_animation_scale 1.0
    adb shell settings put global animator_duration_scale 1.0
    adb shell settings put secure show_ime_with_hard_keyboard 1 || true

    (
      cd apps/android
      ./gradlew :app:installDebug :app:installDebugAndroidTest --no-daemon
    )

    adb logcat -c || true
    adb shell rm -f /sdcard/bangent-m3e-motion.mp4 || true

    adb shell screenrecord --bit-rate 4000000 --time-limit 90 /sdcard/bangent-m3e-motion.mp4 &
    rec_pid=$!
    sleep 1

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

    adb logcat -d > "${out_dir}/logcat-m3e.txt" || true
    adb pull /sdcard/bangent-m3e-motion.mp4 "${out_dir}/bangent-m3e-motion.mp4" || true
    ls -lh "${out_dir}/bangent-m3e-motion.mp4" || true

    if [ "$instr_exit" -ne 0 ] || grep -qE "FAILURES!!!|INSTRUMENTATION_FAILED|Process crashed" "${out_dir}/m3e-instrument.log" || ! grep -q "OK (1 test)" "${out_dir}/m3e-instrument.log"; then
      echo "::error::M3E motion instrumentation test failed"
      exit 1
    fi
    ;;

  *)
    echo "Usage: $0 <e2e|m3e>" >&2
    exit 2
    ;;
esac
