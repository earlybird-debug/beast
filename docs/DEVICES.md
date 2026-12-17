# Devices & Peripherals

The **Devices** page shows Windows audio endpoints and connected peripherals, and explains honestly what beast can control. It never presents a feature as direct control unless the path is implemented and verified.

## What each capability label means

| Label | Meaning |
| --- | --- |
| **Direct control** | beast can change the setting now through a documented Windows interface. Currently this means volume and mute on active Windows audio endpoints, plus saved audio profiles restored with your confirmation. |
| **Status only** | Windows exposes the device name, connection type, class, or status, but beast does not change hardware settings for it. |
| **Requires manufacturer software** | The device has extra settings (lighting, DPI, macros, EQ, firmware, and similar) that need the manufacturer's app, configurator, or a separate compatible tool. beast provides a shortcut when it can find the app, and otherwise opens the official page. |
| **Unsupported** | beast cannot safely control this exact device or connection type (for example, an unidentified generic interface or a configuration connection the maker does not document). |

Each peripheral card shows a short summary and the actions that apply. Open **Device support details** on a card for exact limits, data sources, and notes. Audio cards also show **Device support details** with endpoint information.

## Audio devices

- **Supported now:** Windows Core Audio playback and recording endpoints. Move the volume slider or press mute on a card to change that endpoint only when you take the action.
- **Default device:** Windows protects default playback and recording selection. Use **Open Windows Sound settings** (or the matching shortcut) to choose a default device.
- **Audio profiles:** Save the current volume and mute values for detected endpoints, then restore a saved profile after a confirmation prompt. Restoring writes only to the endpoints named in the profile.
- **Browser version:** lists devices and explains the limitation, but volume, mute, and profile writes work only in the Windows desktop app.

## Peripherals by exact model and connection

Detection uses the exact Windows device name, vendor/product ID where Windows reports it, and connection type. A generic HID interface cannot always be matched to a retail model; those entries stay **Status only** or **Unsupported** instead of guessing.

### Blue Yeti (Logitech)

- **USB Blue Yeti microphone:** **Requires manufacturer software** for Blue VO!CE and G HUB audio profiles. Windows controls input volume and mute directly through the microphone's recording endpoint; use the Audio devices section for that.
- Blue VO!CE, EQ presets, and G HUB profiles have no documented local API, SDK, or URI that beast can call. beast does not automate or click in G HUB windows.
- The card offers **Open Logitech G HUB** (when installed in a known location, otherwise the official page) and **Windows Sound settings**.
- A Yeti entry not connected over USB is shown as **Status only** because the control route cannot be confirmed.

### TRUTHEAR

- **SHIO USB DAC (USB or 2.4 GHz-style USB connection):** **Direct control** for Windows playback volume and mute on its audio endpoint only. Extra DAC settings have no documented live interface in beast.
- **Passive wired TRUTHEAR IEMs:** **Status only**. They have no software control interface; adjust volume on the connected playback device.
- TRUTHEAR publishes drivers and firmware on its official [download center](https://truthear.com/download). beast never installs drivers or flashes firmware automatically. The [SHIO product page](https://truthear.com/products/shio) has model details.
- The card links to the official downloads page and Windows Sound settings.

### EPOMAKER keyboards

EPOMAKER boards do not all use the same firmware or configurator. Support depends on the model Windows reports and the connection type:

- **Wired USB or 2.4 GHz receiver (model named by Windows):** **Requires manufacturer software**. Use [EPOMAKER Hub](https://hub.epomaker.com/) or [VIA](https://usevia.app/) only if EPOMAKER publishes the matching model definition. Some models need a VIA JSON file loaded manually. Support varies by model and firmware revision.
- **Bluetooth:** **Unsupported** for configuration. Bluetooth is documented for typing only; connect by USB cable to configure the keyboard.
- **Unknown connection or generic interface:** **Unsupported** or **Status only** with the model not identified; beast does not guess a configurator route.
- beast does not send keyboard commands, inspect vendor configuration files, or assume VIA/QMK support for an unidentified model. Cards link to EPOMAKER Hub, VIA, and the [EPOMAKER software guides](https://epomaker.com/blogs/software).

### Razer

- **Named Razer model (for example Razer Viper V2 Pro over USB or its wireless receiver):** **Requires manufacturer software**. Lighting, DPI, polling rate, and profiles need Razer Synapse for supported devices.
- **Generic Razer HID interface:** **Status only**. Windows lists a generic HID interface, and beast cannot confirm the exact model from that entry.
- [OpenRazer for Windows](https://github.com/Ar4ikov/openrazer-win) is a separate community user-space HID project (GPL-2.0-or-later, not bundled) with its own model list. Verify exact model support before using it; beast does not check whether it is installed.
- Cards offer **Get/open Razer Synapse** (known install location when present, otherwise the official page) and **Windows device settings**. beast does not inspect Synapse files or send unreviewed hardware commands.

### Logitech (non-Yeti)

- **Named Logitech device:** **Requires manufacturer software** for lighting, DPI, buttons, and profiles through Logitech G HUB or the matching Logitech app.
- **Generic Logitech interface:** **Status only**; the exact model cannot be confirmed.
- The Logitech G developer SDK is proprietary, covers selected G-series lighting and input only, and does not expose audio or Blue VO!CE settings. Solaar supports some Logitech HID++ receivers on Linux only. beast does not bundle these tools or inspect Logitech configuration files.
- Cards offer **Get/open Logitech G HUB** and **Windows device settings**.

### Wooting

- **Wooting keyboard over USB or wireless receiver:** **Requires manufacturer software**. Wootility is required for lighting, actuation, DPI, and profiles; beast shows status only.
- **Bluetooth:** **Status only**. No documented Bluetooth configuration path is known; use Wootility over a wired USB connection.
- The [Wooting Analog SDK](https://github.com/WootingKb/wooting-analog-sdk) (MPL-2.0) reads analog key input only, requires Wootility or the Wooting driver, and cannot set lighting or DPI. beast does not bundle it or send keyboard commands.
- Cards offer **Get/open Wootility** and **Windows device settings**.

### AULA

- **Recognised model names (F75/F75 Pro, F99, S75/S75 Pro, SC900/SC900 Pro, SC390, L99) on USB or a 2.4 GHz receiver:** **Requires manufacturer software**. beast cannot control these boards directly.
- [AULA Toolkit](https://github.com/livvaa/AulaToolkit) (GPL-3.0-or-later, not bundled) is an early community project. Its README lists S75 Pro and SC900 Pro as tested, L99 and SC390 as beta, and F75 as recognised; USB and 2.4 GHz receiver modes are documented, while Bluetooth is status-only. Other models are unverified. beast does not inspect its files or send vendor commands.
- **Generic AULA / SinoWealth / Sonix interface, or an unlisted model:** **Unsupported**, because the exact model cannot be identified safely. The card links to the toolkit page so you can check its model list.

### Xbox and Microsoft

- **Status only.** Windows reports the device name, connection, and status. beast does not send controller commands, install input hooks, or flash firmware.
- Use Windows device settings or the Xbox Accessories app for firmware and button configuration. Cards link to **Windows device settings**.

### Other devices

Unrecognised peripherals are **Status only**: Windows exposes the device name, connection type, and status, and beast does not send hardware commands. The card offers **Windows device settings**.

## Installed manufacturer software

- Desktop builds detect Logitech G HUB, Razer Synapse, and Wootility only in known install locations (standard Program Files paths for their executables). beast does not scan the disk, read app databases, or edit app configuration.
- When an app is found, the card's button opens that app. If it is not found, the button opens the official download page instead. The card label states which action will run.
- App detection is read-only. beast never clicks inside vendor apps, injects input, or automates vendor windows.

## Safety and privacy limits

- **Scans are read-only.** The peripheral scan runs a local PowerShell PnP query limited to keyboard, mouse, HID, USB, Bluetooth, battery, and image classes, capped at 80 entries, and skips hubs, virtual devices, and generic system controller/consumer-control entries. A connected gamepad can still appear (for example, an Xbox gamepad reported by Windows) and is shown as Status only. It reads device name, manufacturer, class, connection type, status, vendor ID, and product ID. It does not collect serial numbers or full device paths.
- **No broad disk scan.** Only known install locations are checked for manufacturer apps.
- **Explicit actions only.** Hardware settings change only after you move a control, toggle mute, or confirm a profile restore. Saved audio profiles are restored only on request.
- **No firmware flashing, input hooks, anti-cheat interaction, or vendor-app click simulation.** Unreviewed hardware commands are never sent.
- **No vendor code is bundled.** Community tools and SDKs listed above are references or separate downloads; see `NOTICE` for licenses.

## What has been verified

- **Tested on this project PC:** Windows audio endpoints (where available), read-only peripheral scan on the actual connected devices (including a real Razer Viper V2 Pro and generic Razer/HID interfaces, an Xbox gamepad, and standard Windows keyboard/mouse interfaces), and audio profile save/restore behavior in the desktop app.
- **Not hardware-tested:** physical Blue Yeti, TRUTHEAR SHIO/IEMs, EPOMAKER, Logitech, Wooting, or AULA devices were not connected. Their cards and support labels follow documented interfaces and official information, but direct hardware behavior for those exact models was not observed.
- **Steam:** remains optional and requires your own Steam Web API key and SteamID64. No live Steam account was available for testing here; validation, secure storage, privacy explanations, and error paths were verified, but real playtime and friend data were not.

If a device's label, model name, or connection type looks wrong, use **Windows device settings** or the official manufacturer software. beast does not override what Windows reports.
