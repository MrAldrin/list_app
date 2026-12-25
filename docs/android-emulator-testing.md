# Android emulator tests

These tests run ListR in Chrome on a disposable virtual Android phone. They never
use production or your local database. No other test command runs them.

## Set up once

You need Linux with hardware virtualization (`emulator -accel-check` must say that
it is usable) and Java 21.

1. Install the [Android command-line tools](https://developer.android.com/studio)
   outside the repository. Accept only the licenses that these packages need. Set
   `ANDROID_HOME="$HOME/Android/Sdk"` and `JAVA_HOME`. Then install the packages.
   Here, `android` is `$ANDROID_HOME/cmdline-tools/latest/bin/android`:

   ```bash
   android --sdk="$ANDROID_HOME" --no-metrics sdk install emulator
   android --sdk="$ANDROID_HOME" --no-metrics sdk install platform-tools
   android --sdk="$ANDROID_HOME" --no-metrics sdk install system-images/android-35/google_apis_playstore/x86_64
   ```

2. Create the virtual phone. Do this only once:

   ```bash
   "$ANDROID_HOME/cmdline-tools/latest/bin/avdmanager" create avd -n listapp_api35 -k 'system-images;android-35;google_apis_playstore;x86_64' -d pixel_6
   ```

## Run

1. Start the virtual phone and unlock it:

   ```bash
   "$ANDROID_HOME/emulator/emulator" -avd listapp_api35 -no-audio -gpu swiftshader -no-snapshot
   ```

2. The first time, open Chrome and answer its terms and privacy questions
   yourself. The tests do not press those buttons.
3. Run the tests from the repository root:

   ```bash
   ANDROID_HOME="$HOME/Android/Sdk" bun run --cwd frontend test:tier android
   ```

## What it checks

- A private room opens in Chrome.
- Installing from the password page gives no access. After sign-in, the installed
  app keeps access when it is opened again.
- The app recovers after airplane mode and a stopped server.

It does not cover cold restarts, HTTPS cookies, offline use or real phones.

## Cleanup

- The tests remove their servers and port mappings.
- They remove the test icon only if it is the only Chrome icon on the phone.
  Otherwise, remove it by hand. Chrome's data is kept.
- The tests fail, not skip, if the emulator is missing. They never use a real
  phone.

Details and past results: [background](background/android-emulator-testing.md).
