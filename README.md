# Multi Proxy Router

Chrome Manifest V3 extension for routing different domains through different proxies.

## Features

- Multiple HTTP, HTTPS, SOCKS4, and SOCKS5 proxy profiles
- Domain wildcard rules such as `github.com` and `*.google.com`
- PAC-script based routing with optional global fallback
- Proxy username/password support through `webRequest.onAuthRequired`
- Options page for full management
- Popup for quick enable/disable and status
- JSON import/export for backup

## Install Locally

1. Open `chrome://extensions`.
2. Enable Developer mode.
3. Click Load unpacked.
4. Select the project folder containing manifest.json.

## Usage

1. Open the extension options page.
2. Add one or more proxies.
3. Add domain rules and choose which proxy each rule should use.
4. Enable the extension and click Save and apply.

Rules are matched by specificity. Exact domains, such as `github.com`, win over wildcard rules. Longer matching domain suffixes win over shorter ones.

## Notes

- Proxy passwords are stored in `chrome.storage.local` without extra encryption.
- Rules only match hostnames, not URL paths.
- Chrome may show permission warnings because the extension needs `proxy`, `webRequest`, and `<all_urls>` for proxy routing and authentication.

## Multiple domains and comments

Each rule row accepts multiple domains in a text area, separated by newlines,
English commas (`,`) or Chinese commas (`，`). All domains in a row share the
selected proxy and enabled switch. The optional comment identifies the whole
rule and is preserved when saving, exporting and importing JSON.

Rules use this JSON structure (the referenced proxy must exist in `proxies`):

```json
{
  "id": "rule-work",
  "patterns": ["github.com", "*.google.com"],
  "comment": "工作服务",
  "proxyId": "proxy-work",
  "enabled": true
}
```

Existing configurations with a single `pattern` are read as a one-item
`patterns` array; missing comments default to `""`. When both fields exist,
`patterns` takes precedence. Saving or exporting writes the new format,
including empty comments. Older extension versions may not read this format.
Invalid domains prevent saving/importing. Duplicates within a row are merged;
the same normalized domain in different rows is rejected.

The popup's “add current website” action splits an existing grouped rule when
needed to change only that domain's proxy or enable only that domain. The new
rule inherits the original comment, and the other domains retain their settings.

Run regression tests with Node.js 22.18+:

```sh
npm ci
npm test
```

## Routing and recovery (1.6.0)

- Turning the extension off releases its proxy settings so Chrome can use the
  underlying browser or system settings. Strict mode is off by default. When
  enabled, Chrome must use the PAC script or fail if the script is unavailable.
  Unmatched hosts can still go DIRECT unless global fallback is enabled.
- Export omits passwords by default. Opt in for each plaintext export if needed.
  Missing passwords become empty unless reuse is selected and ID, protocol, host, port and username all match.
- Changed saves keep five previous configurations by default (adjustable from 1 to 20),
  including unencrypted credentials. Restore loads it into the form. Review it
  before saving. Use Clear history to remove stored backups, including the legacy snapshot.
- Saves from stale pages are rejected. Export unsaved edits before refreshing.
  Profiles sharing a host and port must use the same credentials.

## Managing routes

- Select 直连 DIRECT (proxyId "@direct") to bypass the global proxy for a rule.
  The popup shows the configured route, not a measured exit IP. Ordinary host
  rules include subdomains and take priority over wildcard rules. The editor
  flags shadowed wildcard patterns and duplicate entries.
- Filter rules by domain, comment, proxy or status. Bulk operations apply to
  selected visible rows. Merging requires matching proxy and enabled state.
  Copied rules must be edited to remove duplicate domains before saving.
- Proxy groups are optional. Test all runs sequentially across all groups with
  the saved proxy switch enabled. Stop skips remaining checks after the current
  request. Timing includes PAC switching and the IP lookup.
- File and text imports support replacement or merge. Merge keeps local
  switches, global fallback and existing domains, remapping conflicting IDs.
  Review the preview and save to apply. Older versions cannot read DIRECT rules.

History is pruned oldest first when snapshots exceed the storage budget.
If the newest backup cannot fit, the save is rolled back. Migration preserves
the original configuration in history on first save. Download the raw snapshot
to recover rejected entries. It contains plaintext credentials.

Merge previews compare the hosts named in the rules, including wildcard bases.
The confirmation shows up to 12 changes, prioritizing switches to DIRECT.
For password-free exports, select password reuse only for trusted imports.
