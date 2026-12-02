# SmartIOT — Smart Energy Monitoring & Load-Shedding Dashboard

**Live Demo:** [https://imk2.github.io/SmartConsume/](https://imk2.github.io/SmartConsume/) *(GitHub Pages)*

A zero-dependency, browser-based IoT simulation dashboard for monitoring household electricity consumption across three high-impact appliances (**Air Conditioner**, **Refrigerator**, and **Air Fryer**) and preventing circuit overloads through an automated **Virtual Eco-Relay** load-shedding controller.

Built strictly with **plain HTML5, CSS3, and vanilla JavaScript** (`index.html`, `style.css`, `script.js`)—requiring no external frameworks, paid APIs, cloud services, or physical hardware.

---

## Course Information

- **Course:** ITEC 310 – Internet of Things (Group Lab Project)
- **Instructor:** Dr. Maher Alrahhal
- **University:** Amity University Dubai
- **Semester:** Fall 2026

## Group Members & Contributions

| No. | Student Name | Student ID | Contributions |
| :--- | :--- | :--- | :--- |
| 1 | **Ahmad Salem** | AUD31057 | Core JavaScript architecture (`script.js`), power aggregation and overload control logic (> 3,000 W), Virtual Eco-Relay load-shedding, DEWA AED/kWh cost calculations, VS Code + Google Antigravity CLI workflow, and GitHub repository management (CLO5 & CLO7) |
| 2 | **Rashid Ahmad** | AUD32131 | IoT sensor selection and architecture modeling (SCT-013 current sensor, ZMPT101B voltage sensor, ESP32, modeled Wi-Fi/MQTT telemetry) and IoT Sensor Configuration panel settings (sampling interval, 230 V reference, threshold, Manual/Auto-Sim) (CLO4 & CLO7) |
| 3 | **Shamil Basheer** | AUD31033 | System verification, normal/boundary (3,000 W)/overload/edge-case testing, input validation checks, Telemetry & Action Log verification, and lab test results documentation (CLO5 & CLO6) |
| 4 | **Anas Mohammed Ahmed** | AUD32429 | Dashboard UI walkthrough (`index.html`, `style.css`), status badges, power gauge, appliance toggles, DEWA tariff presets, lab screenshots, and report/README formatting (CLO6) |

---

## Project Purpose

Residential circuits frequently experience peak-demand overloads when heavy inductive and heating loads run simultaneously. **SmartIOT** demonstrates core IoT sensing, edge decision logic, user-configurable telemetry parameters (**CLO7**), and protocol/hardware abstraction (**CLO4**) in an interactive local dashboard with physical appliance controls:

- **Air Conditioner (`20°C – 24°C + 26°C Eco Mode`):** Controlled via `-` / `+` buttons, a temperature slider, and quick preset pills (plus an **OFF** switch -> `0 W`):
  - `26°C (Eco Mode)` -> `800 W` *(Default target of "Set AC to Eco Mode <= 800 W")*
  - `24°C (Default)` -> `1,400 W`
  - `23°C` -> `1,650 W`
  - `22°C` -> `1,900 W`
  - `21°C` -> `2,200 W`
  - `20°C (Max Cool)` -> `2,500 W`
- **Refrigerator (`Level 1 – Level 5`, Continuous Duty):** Controlled via Level 1–5 preset buttons and a 5-step slider (plus an **OFF** switch -> `0 W`):
  - `Level 1 (Mild Cool)` -> `120 W`
  - `Level 2 (Standard / Default)` -> `180 W`
  - `Level 3 (Medium Cold)` -> `250 W`
  - `Level 4 (Extra Cold)` -> `320 W`
  - `Level 5 (Max Freeze)` -> `400 W`
- **Air Fryer (Food Cooking Presets):** Controlled via food mode preset buttons (selecting any food automatically switches the Air Fryer **ON**; selecting `Off / Standby` or toggling **OFF** sets `0 W`):
  - `Off / Standby` -> `0 W`
  - `Reheat / Warm (160°C)` -> `900 W`
  - `Vegetables (180°C)` -> `1,200 W`
  - `Potato / Fries (190°C)` -> `1,500 W`
  - `Chicken / Wings (200°C)` -> `1,700 W`
  - `Steak / Grill (200°C)` -> `1,800 W`

---

## IoT Architecture & Protocol Model (CLO4)

> **Simulation Notice:** This project is a **100% local browser simulation** with **no physical hardware, live Wi-Fi telemetry transmission, or external MQTT broker**. All sensor waveforms, relay states, and MQTT JSON packets are generated locally inside `script.js`.

```text
[1. Sensing Layer (Modeled)]       [2. Edge MCU (JS Engine)]          [3. Actuation & Telemetry]
SCT-013 AC Current Sensor    --->  ESP32 Microcontroller Model  --->  Virtual Eco-Relay (GPIO)
ZMPT101B AC Voltage Sensor         (script.js TelemetryEngine)        Simulated Wi-Fi / MQTT JSON
```

1. **Modeled Physical Sensors:**
   - **SCT-013:** Non-invasive split-core AC current transformer modeled per branch/total load.
   - **ZMPT101B:** Isolated single-phase AC line voltage transformer modeled around the configurable `230 V` RMS reference.
2. **Modeled Edge Microcontroller (`ESP32` via `script.js`):**
   - Reads manual user controls or generates bounded stochastic load fluctuations at the selected sampling interval (`1s`, `2s`, or `5s`).
   - Computes total active power in Watts (`W`) and Kilowatts (`kW`), derives line current (`I = P / V`), evaluates threshold zones, and drives the Virtual Eco-Relay.
3. **Modeled Communication Protocol (`Wi-Fi / MQTT`):**
   - Formats live readings into a structured JSON telemetry payload on topic `home/smartiot/esp32-node-01/telemetry` (inspectable and copyable in the UI) including active AC temperature (`°C`), Refrigerator cooling level (`1–5`), Air Fryer food preset, and overload timer countdown (`overload_delay_s`, `overload_countdown_s`, `overload_phase`) without sending traffic over a network.

---

## Sensor Configuration Options (CLO7)

Inside the **IoT Sensor Configuration** panel, users can configure:

| Parameter | Options / Range | Default | Description |
| :--- | :--- | :--- | :--- |
| **Simulation Mode** | `Manual` / `Live Auto-Simulation` | `Manual` | Choose between direct manual preset controls or periodic automatic load fluctuations around active presets. |
| **Sampling Interval** | `1s`, `2s`, `5s` | `2s` | Controls how frequently Live Auto-Simulation samples and updates telemetry & charts. |
| **Line Voltage Reference** | `100 – 260 V AC` | `230 V` | Voltage reference used to compute derived line current (`I = P / V`). |
| **Overload Threshold** | `200 – 10,000 W` | `3,000 W` | Maximum allowable circuit load before triggering the overload delay countdown (`Total > Threshold`). |
| **Overload Alarm Delay** | `5s`, `10s`, `15s` presets or `1 – 60 s` numeric input | `10 s` | Live-configurable delay timer for sustained overload before triggering the audible dual-tone alarm and Virtual Eco-Relay. |
| **Electricity Tariff** | `0.01 – 2.00 AED/kWh` | `0.29 AED/kWh` | Configurable energy tariff with DEWA residential slab presets (incl. `0.06` fuel surcharge): **Green (`0.29`)**, **Yellow (`0.34`)**, **Orange (`0.38`)**, **Red (`0.44`)**, or **Custom**. |
| **Auto Load-Shedding** | `ON` / `OFF` | `OFF` | Enables automatic Virtual Eco-Relay intervention when sustained overload exceeds the configured delay timer. |

Additionally, the **Load-Shedding & Protection Control** banner provides **Mute / Unmute Alarm** and **Test Beep** buttons (which also unlock the browser Web Audio API `AudioContext` on interaction).

---

## Calculation, Cost Tracking & Decision Rule Logic

### 1. Load & Cost Formulas
$$\text{Total Consumption (W)} = P_{\text{Air Conditioner}} + P_{\text{Refrigerator}} + P_{\text{Air Fryer}}$$

$$\text{Power (kW)} = \frac{\text{Total Consumption (W)}}{1000}, \qquad \text{Line Current (A)} = \frac{\text{Total Consumption (W)}}{V_{\text{ref}}}$$

$$\text{Live Cost Rate (AED/hr)} = \frac{\text{Total W}}{1000} \times \text{tariffRate}$$

$$\text{Projected Monthly Cost (AED/mo)} = \frac{\text{Total W}}{1000} \times 24 \times 30 \times \text{tariffRate}$$

- **Per-Appliance Hourly Cost:** Each appliance card also displays its live individual cost rate (`(Appliance W / 1000) * tariffRate` in `AED/hr`).
- **Cumulative Session Tracking:** During **Live Auto-Simulation**, each sampling tick ($\Delta t = \text{samplingIntervalSec} / 3600\text{ hr}$) accumulates `Session Energy (kWh)` and `Session Cost (AED)`, resetting to `0` (and restoring `0.29 AED/kWh`) when **Reset Defaults** is clicked.

### 2. Three-Tier Visual Status & Two-Phase Overload State Machine

| Total Load Condition | System Status | Overload Alert | Virtual Eco-Relay | UI Status Badge |
| :--- | :--- | :--- | :--- | :--- |
| `Total < 85% of Threshold` | `NORMAL` | `OFF` | `STANDBY` | **Green** (`Normal`) |
| `85% <= Total <= Threshold` | `NORMAL` | `OFF` | `STANDBY` | **Yellow** (`Near Threshold`) |
| `Total > Threshold` *(Phase 1: 0s to Delay)* | `OVERLOAD WARNING` | `OFF` *(Countdown)* | `STANDBY` *(Armed)* | **Amber/Red Countdown** (`Overload`) |
| `Total > Threshold` *(Phase 2: > Delay)* | `OVERLOAD ALERT` | `ON` | `ACTIVE` | **Red Alarm Banner + Beep** (`Overload`) |

### 3. Configurable Overload Delay, Web Audio Beep & Virtual Eco-Relay Action
When `Total Consumption > Overload Threshold` (default `3,000 W`):
- **Phase 1 — Countdown Warning (`0s` up to configured delay, default `10s`):**
  - Displays a live amber/red countdown banner (`"OVERLOAD DETECTED (... W > ... W) — Alarm & Eco-Relay triggering in Xs..."`) ticking down every second.
  - If load drops back `<= Threshold` before the countdown reaches `0`, the timer cancels and resets cleanly.
- **Phase 2 — Sustained Overload Alarm (`> configured delay` seconds):**
  1. Plays a repeating electronic dual-tone beep alarm (`880 Hz / 660 Hz` via browser Web Audio API `OscillatorNode`, zero external audio files) until load drops `<= Threshold` or the user clicks **Mute** / **Acknowledge**.
  2. Displays a prominent red alarm banner (`"ALARM: Circuit overload exceeded [Limit] W for [X] seconds! Shedding non-essential load."`).
  3. Flips **Overload Alert** to `ON`, activates **Virtual Eco-Relay** (in **Auto Load-Shedding** mode, automatically switches the **Air Fryer OFF** first, and if still overloaded sets the **Air Conditioner to 26°C Eco Mode (`800 W`)**), and records a timestamped entry in the **IoT Telemetry & Action Log** table.

---

## Project File Structure

```text
SmartIOT/
├── index.html                  # Semantic dashboard layout, SVG power gauge, appliance cards, CLO4/CLO7 panels, and log table
├── style.css                   # Responsive dark dashboard styling, color-coded badges, gauge & table styles
├── script.js                   # Simulation engine, input validation, overload/Eco-Relay logic, canvas chart, and MQTT JSON builder
├── README.md                   # Project documentation, architecture overview, and usage instructions
└── SmartIOT_Lab_Report.pdf     # Final lab submission PDF report (companion submission deliverable)
```

*(Note: Ensure `index.html`, `style.css`, and `script.js` remain in the same directory when running locally.)*

---

## How to Run Locally

### Option 1: Directly in Any Web Browser (Fastest)
1. Download or clone this repository to your computer.
2. Open the project folder (`SmartIOT/`).
3. Double-click **`index.html`** (or right-click **Open With** -> Chrome, Firefox, Edge, or Safari).
   - Because `script.js` uses classic `<script defer>` loading with no external modules or network calls, it runs immediately over `file://`.

### Option 2: Using VS Code
#### Using the Live Server Extension
1. Open the project folder in **Visual Studio Code** (`File -> Open Folder...`).
2. Install the **Live Server** extension (`ritwickdey.LiveServer`) if not already installed.
3. Right-click **`index.html`** in the VS Code Explorer and select **`Open with Live Server`**.
4. Your browser will open at `http://127.0.0.1:5500/index.html`.

#### Using the VS Code Integrated Terminal
1. Open the VS Code integrated terminal (``Ctrl + ` `` or **Terminal -> New Terminal**) inside the project folder.
2. Start a local static server with Python:
   ```bash
   python3 -m http.server 8000
   ```
3. Open `http://localhost:8000` in your web browser.

---

## Quick Verification Walkthrough

1. **Normal State:** On load (`AC 24°C = 1,400 W` + `Fridge Level 2 = 180 W` + `Air Fryer Off = 0 W` = `1,580 W`), verify **Status = `NORMAL`**, **Overload Alert = `OFF`**, and **Virtual Eco-Relay = `STANDBY`** (Green badges).
2. **Exact Boundary (`3,000 W`):** Set AC = `24°C (1,400 W)`, Fridge = `Level 5 (400 W)`, Air Fryer = `Vegetables 180°C (1,200 W)` (`Total = 3,000 W`). Verify badges turn **Yellow (`Near Threshold >= 85%`)** while **Status remains `NORMAL`**, **Alert remains `OFF`**, and no countdown starts.
3. **Overload Countdown, Dual-Tone Alarm & Load-Shedding (`3,580 W`):** Click **Demo Overload** (`AC 22°C = 1,900 W` + `Fridge Level 2 = 180 W` + `Air Fryer Potato / Fries = 1,500 W` = `3,580 W > 3,000 W`). Watch the Phase 1 live countdown timer (`10s -> 1s`), test **Cancel Early** (e.g. click `26°C Eco` before `0s`), or let Phase 2 trigger the `880 Hz / 660 Hz` Web Audio alarm, red banner, **OVERLOAD ALERT = ON**, and **Auto Load-Shedding** / **IoT Telemetry & Action Log** events. Use **Test Beep** and **Mute / Unmute Alarm** in the Load-Shedding banner to test audio anytime.
4. **CLO7 Delay & Input Validation:** Test the `5s` / `10s` / `15s` delay presets or enter an out-of-range value (e.g. `120` in Overload Alarm Delay or `30` in Line Voltage) to verify automatic clamping and the inline validation banner.

---

## Limitations & Future Real-Hardware Improvements

### Current Limitations
- **Simulated Telemetry Only:** Wattage fluctuations are generated stochastically in JavaScript rather than sampled from physical AC mains wiring.
- **Unity Power Factor Assumption:** Derived current uses $I = P / V_{\text{ref}}$ without modeling reactive power or phase angle ($\cos \phi$) for inductive compressor motors.
- **No Persistent Storage:** Telemetry history and event logs reside in browser memory and reset on page reload.
- **No Live Broker Transport:** MQTT payloads are previewed locally in JSON format rather than transmitted over TCP/WebSockets to a broker.

### Future Real-Hardware Improvements
- **ESP32 + Physical Sensor Integration:** Sample true RMS current and voltage via **SCT-013** and **ZMPT101B** connected to ESP32 ADC pins (e.g., using `EmonLib`) to measure real, apparent, and reactive power (`PF`).
- **Physical Solid-State Relay (SSR) Actuation:** Connect an opto-isolated relay module to ESP32 GPIO pins to physically switch non-essential high-draw outlets or send IR/smart-plug Eco commands to the AC.
- **Live MQTT & Time-Series Backend:** Publish TLS-secured telemetry (`MQTTS`) to a Mosquitto or EMQX broker feeding **Node-RED**, **InfluxDB**, and **Grafana** for multi-day `kWh` energy tracking and billing analytics.
- **Browser Persistence & Export:** Add `localStorage` persistence and CSV/JSON export for the Telemetry & Action Log.
# SmartConsume
