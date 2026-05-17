# Adobe Scan Bulk Downloader


Chrome Extension (Manifest V3) for scanning and bulk-downloading Adobe Document Cloud files using Adobe endpoints, with a persistent side panel UI.

## Why this project?

When I decided to cancel my Adobe subscription, I discovered there was no straightforward way to download all my PDF files from Adobe Document Cloud. After searching online, I found two Chrome extensions, but both required payment to download more than 50 files. This inspired me to create a better solution—an open-source extension that allows anyone to easily download their entire library without limitations. I hope this tool helps others who face the same challenge.

![Adobe Scan Bulk Downloader side panel](image.png)

## Features

- Persistent side panel workflow (no popup dependency)
- Full-library scan from Adobe Document Cloud
- Bulk download with progress and stop/resume flow
- Folder mirroring enabled by default
- Configurable delay between downloads to reduce throttling risk
- Live token readiness guidance in the side panel

## Project Structure

- `manifest.json` - MV3 extension manifest and permissions
- `background.js` - service worker for scan/download orchestration
- `content.js` - content bridge on Adobe pages
- `page-script.js` - token extraction from page context
- `sidepanel.html` - side panel markup
- `sidepanel.css` - side panel styles
- `sidepanel.js` - side panel behavior and UI state
- `icons/` - extension icons

## Requirements

- Google Chrome (MV3 + Side Panel support)
- Signed-in Adobe account at https://acrobat.adobe.com

## Local Install (Unpacked)

1. Open `chrome://extensions/`
2. Enable Developer mode
3. Click Load unpacked
4. Select this project folder
5. Pin the extension (optional), then click the extension icon to open side panel

## Usage

1. Open `https://acrobat.adobe.com` and sign in
2. Open the extension side panel
3. If token is not ready, click Reload Adobe Page and wait for page load
4. Click Scan for Files
5. After scan completes, click Download All
6. Adjust Delay between downloads if needed

## Permissions

- `downloads` - save files
- `activeTab` - interact with active Adobe tab
- `scripting` - script injection support
- `storage` - persist session state and delay setting
- `tabs` - active tab query/reload
- `sidePanel` - side panel behavior

## Notes

- This project is not affiliated with Adobe.
- Adobe may change endpoints/UI behavior over time, which can require updates.
