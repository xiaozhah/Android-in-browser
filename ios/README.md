# The iPhone app

The [player](../player/) in a web view, with what a page cannot have: internet. What the page cannot reach by itself, the app connects to on the iPhone's own Wi-Fi or mobile network. No server is involved.

- `Android/Network.swift` speaks [Wisp](https://github.com/MercuryWorkshop/wisp-protocol) with the page, over the web view's messages: TCP and UDP. Connections to the iPhone itself are refused. iOS asks before devices in your local network are reached.
- `Android/App.swift` is the screen. A swipe from an edge belongs to Android first. When the app goes to the background, it asks iOS for the time to save the phone.

## Install

You need a Mac with Xcode 27, and an iPhone with iOS 27.

1. Open `Android.xcodeproj`, select the target, and choose your team under Signing & Capabilities. Change the bundle identifier if it is taken.
2. Connect the iPhone, select it, and press Run.

With a free Apple account the app has to be installed again after seven days.

A debug build loads another page with the launch argument `-site http://localhost:8742/`, and keeps to it from then on.

It has been tested in the simulator only.
