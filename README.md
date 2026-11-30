<div align="center">
  <a href="https://share.lichangzhuo.xyz/">
    <img src="public/images/android-chrome-512x512.png" alt="PairDrop logo" width="120" height="120">
  </a>

  # PairDrop

  Send files and text directly between browsers on the same local network.

  [Open PairDrop](https://share.lichangzhuo.xyz/)

  Based on [PairDrop](https://github.com/schlagmichdoch/PairDrop), originally forked from [Snapdrop](https://github.com/RobinLinus/snapdrop).
</div>

## How to transfer

1. Put both devices on the same local network. Connect them to the same Wi-Fi, or turn on a hotspot on one phone and connect the other device to it.
2. Open PairDrop on both devices. Create a room and share the invite link, five-letter room code, or QR code so the other device can join.
3. When the other device appears under **Available devices**, choose **Files** or **Text**. Recipients can review incoming file requests and preview supported images before accepting.

If the devices are already on the same network and still cannot find each other, check the proxy settings on both devices or temporarily turn off the proxy and retry. When a room member is visible but the direct connection is pending, try **Reconnect** on the main page.

## Features

- **Local browser-to-browser transfers.** Files and text travel over a direct WebRTC connection. The server handles discovery and connection setup. Temporary rooms help devices find each other, and transfers require a reachable local network path.
- **Temporary rooms.** Create, join, copy an invite, or leave directly from the main screen.
- **File and text sharing.** Send multiple files, preview supported images in incoming requests, and track file transfer progress.
- **Recognizable devices.** Each device has a display name and a short ID. Custom names are saved in the current browser.
- **Desktop and mobile layouts.** Use PairDrop in a modern browser on a computer or phone.

## Screenshots

### Desktop

![PairDrop desktop workspace with an active room and file and text actions](docs/pairdrop-workspace-desktop.png)

### Mobile

<img src="docs/pairdrop-workspace-mobile.png" width="340" alt="PairDrop mobile workspace with room controls, network guidance, and file and text actions">

## Run locally

Use Node.js 22, the version used in CI.

```sh
npm ci
npm start
```

Open [PairDrop on localhost](http://localhost:3000/). This repository uses a [manual GitHub Actions workflow](.github/workflows/pairdrop-ci-deploy.yml) for Azure deployments.

## Upstream translations on [Hosted Weblate](https://hosted.weblate.org/engage/pairdrop/)
<a href="https://hosted.weblate.org/engage/pairdrop/">
<img src="https://hosted.weblate.org/widget/pairdrop/horizontal-blue.svg" alt="Translation status" style="width: 300px" />
</a>

## Technologies
* Vanilla HTML5 / JS ES6 / CSS 3 frontend
* [WebRTC](http://webrtc.org/) / WebSockets
* [Node.js](https://nodejs.org/en/) backend
* [Progressive web app (PWA)](https://en.wikipedia.org/wiki/Progressive_web_app) unified functionality
* [IndexedDB API](https://developer.mozilla.org/en-US/docs/Web/API/IndexedDB_API) storage handling
* [zip.js](https://gildas-lormeau.github.io/zip.js/) library
* [cyrb53](https://github.com/bryc/code/blob/master/jshash/experimental/cyrb53.js) super-fast hash function
* [NoSleep](https://github.com/richtr/NoSleep.js) display sleep, add wake lock ([MIT](licenses/MIT-NoSleep))
* [heic2any](https://github.com/alexcorvi/heic2any) HEIC/HEIF to PNG/GIF/JPEG ([MIT](licenses/MIT-heic2any))
* [Weblate](https://weblate.org/) web-based localization tool
* [BrowserStack](https://www.browserstack.com/) was used for upstream browser testing

## Support the upstream project
<a href="https://www.buymeacoffee.com/pairdrop" target="_blank">
<img src="https://cdn.buymeacoffee.com/buttons/v2/default-blue.png" alt="Buy me a coffee" style="height: 60px !important;width: 217px !important;" >
</a>
<br />
<br />

The link above supports the upstream PairDrop project.

## Contributing
To contribute, follow the [Contributing Guidelines](CONTRIBUTING.md) and open a [pull request](https://github.com/LCZcoding/PairDrop/pulls).
