#!/bin/bash
# Installs the app on the test phone, walks through its screens, and saves a
# picture of each one plus any crash report into device-out/.
set -u
OUT=device-out
mkdir -p "$OUT"
PKG=com.safewatch.app

shot() { sleep "${2:-3}"; timeout 30 adb exec-out screencap -p > "$OUT/$1.png"; alive "$1"; }
alive() { if [ -z "$(timeout 20 adb shell pidof $PKG | tr -d '\r')" ]; then echo "NOT RUNNING after $1" | tee -a "$OUT/summary.txt"; fi; }
tap() { timeout 60 python3 tools/tap.py "$@" | tee -a "$OUT/summary.txt"; }
back() { adb shell input keyevent 4; sleep 1; }
swipe_up() { adb shell input swipe 540 1700 540 600 400; }
# The test phone's own launcher sometimes stops answering just after it starts; its "isn't responding" box would cover the app.
no_anr() { timeout 30 python3 tools/tap.py "Wait" exact > /dev/null && echo "dismissed an 'isn't responding' box" | tee -a "$OUT/summary.txt"; }
start() { adb shell am force-stop $PKG; adb shell am start -W -n $PKG/.MainActivity > /dev/null; }
# Brings the app's Home forward without stopping it, so work going on in the background carries on.
home() { adb shell am start -W -n $PKG/.MainActivity --ei tab 0 > /dev/null; }
# Taps something further down a long screen, scrolling until it is in view.
tap_scrolling() { for i in 1 2 3 4 5 6 7 8 9 10; do timeout 60 python3 tools/tap.py "$1" > /dev/null && { echo "tap: $1" | tee -a "$OUT/summary.txt"; return 0; }; [ $i = 1 ] && no_anr; swipe_up; sleep 1; done; echo "tap: '$1' not found on the screen" | tee -a "$OUT/summary.txt"; }

# Shared scene lists: is the public service that offers them answering, and what does it send?
for u in "https://cleanstream.elfhosted.com/api/filters" "https://cleanstream.elfhosted.com/api/skips/tt0133093" "https://cleanstream.elfhosted.com/api/skips/tt0120338" "https://cleanstream.elfhosted.com/manifest.json"; do
  name=$(echo "$u" | sed 's|.*/api/||; s|.*/||; s|[^A-Za-z0-9]|-|g')
  code=$(curl -sL -m 25 -o "$OUT/scene-lists-$name.txt" -w '%{http_code} %{content_type} %{size_download}' "$u")
  echo "scene lists: $u answered $code" | tee -a "$OUT/scene-lists.txt"
  head -c 6000 "$OUT/scene-lists-$name.txt" > "$OUT/scene-lists-$name.cut" && mv "$OUT/scene-lists-$name.cut" "$OUT/scene-lists-$name.txt"
  [ -s "$OUT/scene-lists-$name.txt" ] || echo "(nothing)" > "$OUT/scene-lists-$name.txt"
done

adb install -r app/build/outputs/apk/edenos/debug/app-edenos-debug.apk
adb logcat -c
: > "$OUT/summary.txt"
# Keeps a running copy of the phone's log, so there is a record even if the phone stops responding.
adb logcat -v time > "$OUT/logcat.txt" &

# The opening plays only with animations on, which this test phone has off: on for it, recorded, then off again.
animations() { for s in animator_duration_scale transition_animation_scale window_animation_scale; do adb shell settings put global $s "$1"; done; }
animations 1
adb shell screenrecord --time-limit 7 /sdcard/opening.mp4 & recording=$!
sleep 1
start;                    shot 00a-opening 0.9
shot 00b-opening 0.5
shot 00c-opening 0.4
wait $recording; adb pull /sdcard/opening.mp4 "$OUT/00-opening.mp4" > /dev/null 2>&1
animations 0
sleep 1;                  no_anr; shot 00-welcome 2
tap_scrolling "Start watching"; shot 01-home 16
swipe_up;                 shot 02-home-shelves 3

start;                    sleep 6
tap "Netflix";            shot 03-service 10
swipe_up;                 shot 03b-service-lower 3

start;                    sleep 5
tap "Search";             sleep 2
adb shell input text "lanterns"; adb shell input keyevent 66
shot 04-search 8
tap "Lanterns";           shot 05-title 8
tap "Watch on HBO Max";   shot 06-watch 16

start;                    sleep 5
tap "YouTube";            shot 07-youtube 16
adb shell input tap 540 400; sleep 1
adb shell input text "ted%screativity"; adb shell input keyevent 66
shot 08-youtube-search 10
adb shell input tap 300 760
shot 09-video 10
# Play on TV: the video starts here silently to read its captions, then goes to the TV's YouTube app.
# YouTube will not play for this test phone (below), so it ends at the question about captions.
tap "Play on TV";         shot 09c-play-on-tv 22
timeout 60 python3 tools/tap.py "Got it" > /dev/null   # the phone's own one-time note about full screen
back; back;               sleep 2
swipe_up; swipe_up;       sleep 1
tap "Show comments";      shot 09b-comments 8
# Playing a YouTube video is not tried here: YouTube asks visitors from data centres, such as
# this test phone, to sign in first. On a home or mobile connection it plays.

start;                    sleep 5
tap "Settings";           shot 11-settings 3
tap "Language";           shot 11b-settings-language 2
tap_scrolling "Choose words"; shot 12-words 3
start;                    sleep 5
tap "Settings";           sleep 2
tap "Nudity";             shot 13-settings-nudity 2
# The emulator's browser engine has no decoder for the usual MP4 video, so the film has to be WebM.
VIDEO=""
for u in \
  "https://media.xiph.org/tearsofsteel/tears_of_steel_1080p.webm" \
  "https://media.xiph.org/tearsofsteel/tears_of_steel_720p.webm" \
  "https://media.xiph.org/mango/tears_of_steel_1080p.webm" \
  "https://media.w3.org/2010/05/sintel/trailer.webm"; do
  code=$(curl -s -o /dev/null -r 0-2000 -m 20 -w '%{http_code}' "$u")
  echo "test film $u answered $code" | tee -a "$OUT/summary.txt"
  if [ -z "$VIDEO" ] && { [ "$code" = "200" ] || [ "$code" = "206" ]; }; then VIDEO="$u#t=40"; fi
done
# The settings page is long: scroll until the row is in view.
for i in 1 2 3 4 5; do timeout 60 python3 tools/tap.py "Test the blur" > /dev/null && { echo "tap: Test the blur" | tee -a "$OUT/summary.txt"; break; }; swipe_up; sleep 1; done
sleep 1
if [ -n "$VIDEO" ]; then
  adb shell am start -a android.intent.action.VIEW -d "$VIDEO" -n $PKG/.browser.BrowserActivity > /dev/null
  sleep 4; tap "Got it"
  shot 14-player 12
  adb shell input tap 1200 250
  shot 14b-player-controls 1
  shot 14c-player-later 8
  shot 14d-player-later 8
  shot 14e-player-later 8
  shot 14f-player-later 8
  shot 14g-player-later 8
  shot 14h-player-later 8
  shot 14i-player-later 8
  shot 14j-player-later 8
  shot 14k-player-later 8
  # What the hidden look-ahead copy of the video saw, kept by the app while the blur test is on.
  timeout 30 adb exec-out run-as $PKG cat cache/look-ahead-test.png > "$OUT/14z-look-ahead-copy.png" 2>/dev/null
  [ -s "$OUT/14z-look-ahead-copy.png" ] || { rm -f "$OUT/14z-look-ahead-copy.png"; echo "no picture from the look-ahead copy" | tee -a "$OUT/summary.txt"; }
fi
adb logcat -d -s SafeWatch:I > "$OUT/filter-log.txt"; echo "(end of filter log)" >> "$OUT/filter-log.txt"

start;                    sleep 5
tap "Settings";           sleep 2
tap "Language";           sleep 1
tap_scrolling "Filter report"; shot 14r-filter-report 3
back
back
tap "Player";             shot 15-settings-player 2
back
tap "Superclean";         shot 15b-settings-superclean 2
back

# ---- Clean copies for the TV, from pages served by the test computer (with captions) ----
make_copy() {  # $1: a name for the files, $2: the page
  adb logcat -c
  adb shell am start -a android.intent.action.VIEW -d "http://10.0.2.2:8765/$2" -n $PKG/.browser.BrowserActivity > /dev/null
  shot "$1-page" 10
  tap "More";               sleep 1
  tap "Send to TV";         shot "$1-send" 3
  # From here the test computer's connection is shaky: each piece fails once (see tools/test-site.py).
  curl -s -m 5 -o /dev/null http://127.0.0.1:8765/shaky-on
  tap "Clean copy to TV";   sleep 3
  timeout 60 python3 tools/tap.py "Allow" > /dev/null
  shot "$1-making" 5
  for i in $(seq 1 60); do
    if adb logcat -d -s SafeWatch:I | grep -q "clean copy made\|clean copy not made"; then break; fi
    sleep 10
  done
  adb logcat -d -s SafeWatch:I | grep -i "clean copy" | tee -a "$OUT/summary.txt"
  shot "$1-copies" 3
  timeout 60 adb exec-out run-as $PKG sh -c 'cat "$(ls -t files/clean/*.mp4 | head -1)"' > "$OUT/$1.mp4"
  ls -la "$OUT/$1.mp4" | tee -a "$OUT/summary.txt"
  [ -s "$OUT/$1.mp4" ] || rm -f "$OUT/$1.mp4"
  adb logcat -d -s SafeWatch:I > "$OUT/$1-log.txt"
  # How the download got through the shaky connection.
  { echo "shaky connection for $1:"; cat /tmp/tvsite/shaky.txt 2>/dev/null; rm -f /tmp/tvsite/shaky.txt
    adb logcat -d -s SafeWatch:I | grep -E "try [0-9]+ of|carrying on|starts over|earlier try|fresh addresses" | head -20; } | tee -a "$OUT/summary.txt"
}
if curl -s -o /dev/null -m 5 http://127.0.0.1:8765/page.html; then
  start;                  sleep 5
  tap "Settings";         sleep 2
  shot 16-settings-list 1
  tap "Nudity";           shot 16b-settings-nudity 2
  for i in 1 2 3 4 5 6; do timeout 60 python3 tools/tap.py "Test the blur" > /dev/null && { echo "tap: Test the blur (for the clean copy)" | tee -a "$OUT/summary.txt"; break; }; swipe_up; sleep 1; done
  make_copy 18-file-copy page.html
  tap "Test clip";        shot 18e-copy-options 2
  tap "Send to TV";       shot 18f-tv-search 8
  back
  tap_scrolling "Link with TV code"; shot 18g-link-youtube 2
  back; back
  make_copy 18-stream-copy stream.html
  back; back

  # ---- Superclean, with the test computer standing in for Anthropic (the app uses it only with this made-up key) ----
  # Past the welcome and with the made-up key, set straight into the app's settings, so nothing on screen can stop it.
  adb shell am force-stop $PKG
  timeout 30 adb exec-out run-as $PKG cat shared_prefs/safewatch.xml > /tmp/eden-prefs.xml 2>/dev/null
  python3 - /tmp/eden-prefs.xml <<'PY'
import re, sys
p = sys.argv[1]
try: x = open(p).read()
except OSError: x = ""
if "<map" not in x: x = "<?xml version='1.0' encoding='utf-8' standalone='yes' ?>\n<map>\n</map>\n"
x = re.sub(r'\s*<(boolean|string) name="(welcomed|claudeKey)"[^>]*?(/>|>.*?</string>)', '', x, flags=re.S)
x = x.replace("</map>", '    <boolean name="welcomed" value="true" />\n    <string name="claudeKey">test-key-for-the-device-check</string>\n</map>')
open(p, "w").write(x)
PY
  timeout 30 adb exec-in run-as $PKG sh -c 'cat > shared_prefs/safewatch.xml' < /tmp/eden-prefs.xml
  start;                  sleep 5; no_anr
  tap "Settings";         sleep 2
  tap "Superclean";       shot 22-settings-superclean-top 2
  tap_scrolling "Claude API key"; sleep 2
  tap "CANCEL";           sleep 1
  tap_scrolling "Test key"; shot 22-key-test 6
  tap "CLOSE";            sleep 1
  shot 22-settings-superclean 1
  tap "What it takes out"; shot 22a-superclean-choices 2
  swipe_up; swipe_up;     shot 22b-superclean-choices-lower 2
  tap "CANCEL";           sleep 1
  adb logcat -c
  adb shell am start -a android.intent.action.VIEW -d "http://10.0.2.2:8765/page.html" -n $PKG/.browser.BrowserActivity > /dev/null
  sleep 10
  tap "More";             sleep 1
  tap "Send to TV";       shot 22c-send-superclean 3
  tap "Superclean to TV"; shot 22d-superclean-picker 12  # the picker: language, and the Parents Guide once Claude has read it
  tap_scrolling "A man is shot by a robot at the end of the film; no blood is shown."; shot 22d2-picked 1
  tap_scrolling "Review and Superclean"; shot 22d3-review 2
  tap "APPROVE AND START"; shot 22d4-superclean-started 3
  home;                   sleep 4; shot 22e-home-scrubbing 1
  sleep 20;               shot 22f-home-scrubbing-later 1
  for i in $(seq 1 60); do
    if adb logcat -d -s SafeWatch:I | grep -q "clean copy made\|clean copy not made"; then break; fi
    sleep 10
  done
  adb logcat -d -s SafeWatch:I | grep -i "clean copy\|superclean\|parents guide" | tee -a "$OUT/summary.txt"
  # The review before the copy is made: open it from Home, check one, move on, then finalize.
  home;                   sleep 4; shot 22g-home-review 1
  tap "Review";           shot 22g2-review 6
  tap_scrolling "✓ Looks right"; shot 22g3-review-checked 4
  tap "Finalize";         shot 22g4-finalize-ask 2
  tap "FINALIZE";         shot 22g5-finalizing 4
  for i in $(seq 1 40); do
    if adb logcat -d -s SafeWatch:I | grep -q "finalized copy made\|finalizing failed"; then break; fi
    sleep 5
  done
  adb logcat -d -s SafeWatch:I | grep -i "finaliz" | tee -a "$OUT/summary.txt"
  home;                   sleep 4; shot 22i-home-scrubbed 1
  timeout 60 adb exec-out run-as $PKG sh -c 'cat "$(ls -t files/clean/*.mp4 | head -1)"' > "$OUT/22-superclean-copy.mp4"
  [ -s "$OUT/22-superclean-copy.mp4" ] || rm -f "$OUT/22-superclean-copy.mp4"
  # Each copy should have its cover picture beside it.
  timeout 30 adb exec-out run-as $PKG ls -la files/clean/ | tee -a "$OUT/summary.txt"
  timeout 60 adb exec-out run-as $PKG sh -c 'cat "$(ls -t files/clean/*.jpg | head -1)"' > "$OUT/22-cover.jpg"
  [ -s "$OUT/22-cover.jpg" ] && echo "cover picture: made" | tee -a "$OUT/summary.txt" || { echo "cover picture: MISSING" | tee -a "$OUT/summary.txt"; rm -f "$OUT/22-cover.jpg"; }
  tap "Test clip";        shot 22j-copy-options 3
  tap "What was taken out"; shot 22j2-taken-out 3
  tap "Show the words";   shot 22j3-taken-out-words 2
  adb shell input swipe 540 1700 540 600 400; shot 22j4-taken-out-more 2
  timeout 30 adb exec-out run-as $PKG sh -c 'cat "$(ls -t files/clean/*.removed.json | head -1)"' | tee -a "$OUT/summary.txt"; echo | tee -a "$OUT/summary.txt"
  tap "Watch on Phone";   shot 22k-copy-on-phone 5
  back
  adb logcat -d -s SafeWatch:I > "$OUT/22-superclean-log.txt"
  cp /tmp/tvsite/anthropic-requests.txt "$OUT/22-anthropic-requests.txt" 2>/dev/null || echo "the stand-in for Anthropic was sent nothing" | tee -a "$OUT/summary.txt"
  back; back
else
  echo "no test site for the clean copy" | tee -a "$OUT/summary.txt"
fi

# ---- The Browser tab: quick links, the bar at the bottom, hiding it, its menu ----
start;                    sleep 5
tap "Browser";            shot 19-browser-links 4
tap "Wikipedia";          shot 19b-browser-page 10
swipe_up;                 shot 19c-bar-hidden 2
adb shell input swipe 540 900 540 1500 300; shot 19d-bar-back 2
tap "More";               shot 19e-browser-menu 2
back
cp /tmp/tvsite/setup.log "$OUT/test-site-setup.txt" 2>/dev/null; ls -la /tmp/tvsite >> "$OUT/test-site-setup.txt" 2>&1

# ---- Arranging the tabs: move Home one place along, icons only, then put everything back ----
start;                    sleep 5
tap "Settings";           sleep 2
tap "Home and tabs";      sleep 2
tap_scrolling "Arrange tabs"; shot 20-arrange-tabs 2
tap "Move down";          shot 20b-arrange-moved 1
tap "DONE";               shot 20c-tabs-moved 2
tap "Icons only";         shot 20d-icons-only 2
tap "Icons and names";    sleep 1
tap "Arrange tabs";       sleep 1
tap "RESET";              shot 20e-tabs-reset 2

# ---- TV Mode, on a pretend TV (a second screen drawn over this phone's own) ----
adb shell settings put global overlay_display_devices 720x405/160; sleep 4
adb shell input swipe 540 1200 540 260 700; sleep 1   # moves the pretend TV out of the remote's way
start;                    shot 21-tv-offer 6
timeout 60 python3 tools/tap.py "EDENTV" | tee -a "$OUT/summary.txt" | grep -q " at " || adb shell am start -n $PKG/.tv.TvModeActivity > /dev/null
shot 21b-tv-home 8
tap "Home";               sleep 1
pad() { timeout 60 python3 tools/tap.py Touchpad exact "$1" | tee -a "$OUT/summary.txt"; sleep 1; }
pad 0.9,0.5; pad 0.9,0.5; shot 21c-tv-moved 1
pad 0.1,0.5;              shot 21d-tv-moved 1
pad 0.5,0.5;              shot 21e-tv-page 12
adb shell input swipe 400 1500 700 1300 300; shot 21f-tv-pointer 2
adb shell input swipe 990 900 990 1500 500; shot 21f2-tv-scrolled 2   # the scroll strip down the touchpad's side
tap "Keyboard";           shot 21f3-tv-keyboard 2
back
tap "Back";               shot 21g-tv-back 4
tap "Exit";               shot 21h-tv-exit 3
# Quick links on the TV: the browser's start screen, worked with the remote's arrows and OK.
start;                    sleep 4
tap "edenTV";             sleep 6
adb shell am start -n $PKG/.browser.BrowserActivity --es url file:///android_asset/start.html > /dev/null; shot 21k-tv-quicklinks 7
tap "Arrows";             sleep 1
pad 0.9,0.5; pad 0.9,0.5; shot 21l-tv-quicklink-picked 1
pad 0.5,0.5;              shot 21m-tv-quicklink-opened 10
tap "Exit";               sleep 2
# A scrubbed movie in edenTV mode: the movie on the pretend TV, the remote on the phone.
if adb exec-out run-as $PKG ls files/clean/ 2>/dev/null | grep -q mp4; then
  home;                   sleep 4
  tap "Test clip";        sleep 2
  tap "edenTV mode";      shot 21i-copy-on-tv 6
  pad 0.5,0.5;            shot 21j-copy-paused 2
  tap "Exit";             sleep 2
  back
fi
adb shell settings delete global overlay_display_devices; sleep 2
adb logcat -d -s SafeWatch:I | grep -i "TV Mode" | tee -a "$OUT/summary.txt"

start;                    sleep 5
tap "Settings";           sleep 2
tap "Look and sound";     sleep 2
tap_scrolling "Light";    shot 17-light 5
start;                    shot 17b-light-home 8
# The look settings, and edenTV's themes previewed on the phone.
tap "Settings";           sleep 2
tap "Look and sound";     sleep 2
tap_scrolling "Square";   shot 17c-square-corners 4
tap_scrolling "Larger";   shot 17d-larger-text 4
tap_scrolling "Standard"; sleep 3
tap_scrolling "Rounded";  sleep 3
tap_scrolling "Pebble";   shot 17e-sounds 2
back
tap "edenTV";             shot 17f-edentv-settings 6
tap "Aurora";             shot 17g-edentv-aurora 4
adb shell input swipe 900 700 200 700 500; shot 17h-edentv-preview-moved 2
tap_scrolling "Large";    sleep 1
tap_scrolling "Circle";   sleep 1
tap_scrolling "Every app"; sleep 1
adb shell input swipe 540 1400 540 2000 300; shot 17i-edentv-tiles 3
echo "phone state at the end: $(timeout 20 adb get-state 2>&1)" | tee -a "$OUT/summary.txt"

echo "crash log:" > "$OUT/crash.txt"
timeout 30 adb logcat -d -b crash >> "$OUT/crash.txt"
echo "problems found in the log:" > "$OUT/problems.txt"
grep -n "FATAL EXCEPTION\|Fatal signal\|ANR in\|Process com.safewatch.app.*died\|has died" "$OUT/logcat.txt" | tail -30 >> "$OUT/problems.txt"
echo "--- problems ---"; cat "$OUT/problems.txt"
echo "--- summary ---"; cat "$OUT/summary.txt"
exit 0
