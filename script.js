/**
 * SmartIOT — Smart Energy Monitoring & Load-Shedding Simulation Engine
 *
 * Pure browser-side JavaScript (no frameworks, external libraries, audio files,
 * or live networking hardware). Simulates an ESP32 node reading SCT-013
 * (AC current) and ZMPT101B (AC line voltage) sensors, physical appliance presets
 * (AC temperature °C, Refrigerator cooling levels 1–5, Air Fryer food modes),
 * a 2-phase configurable overload delay countdown with Web Audio repeating
 * single-beep alarm (1.2s pulse), Priority Auto-Eco load-shedding, and
 * timestamped telemetry logging.
 */
(function () {
  "use strict";

  /* ========================================================================
     1. Specifications, Physical Appliance Presets & Default Constants
     ======================================================================== */
  const AC_TEMP_PRESETS = {
    24: { tempC: 24, watts: 800, label: "24°C (Eco)", eco: true },
    23: { tempC: 23, watts: 1100, label: "23°C", eco: false },
    22: { tempC: 22, watts: 1400, label: "22°C (Default)", eco: false },
    21: { tempC: 21, watts: 1850, label: "21°C", eco: false },
    20: { tempC: 20, watts: 2300, label: "20°C (Max Cool)", eco: false },
  };

  const FRIDGE_LEVEL_PRESETS = {
    1: { level: 1, watts: 100, name: "Light Cool", label: "Level 1 — Light Cool" },
    2: { level: 2, watts: 140, name: "Cool", label: "Level 2 — Cool" },
    3: { level: 3, watts: 180, name: "Default", label: "Level 3 — Default" },
    4: { level: 4, watts: 260, name: "Cold", label: "Level 4 — Cold" },
    5: { level: 5, watts: 360, name: "Max Freeze", label: "Level 5 — Max Freeze" },
  };

  const FRYER_FOOD_PRESETS = {
    off: { id: "off", label: "Off / Standby", shortLabel: "Off", watts: 0 },
    reheat: { id: "reheat", label: "Reheat", shortLabel: "Reheat", watts: 900 },
    fish: { id: "fish", label: "Fish / Seafood", shortLabel: "Fish / Seafood", watts: 1200 },
    fries: { id: "fries", label: "Potato / Fries", shortLabel: "Potato / Fries", watts: 1500 },
    chicken: { id: "chicken", label: "Chicken", shortLabel: "Chicken", watts: 1700 },
    steak: { id: "steak", label: "Steak / Meat", shortLabel: "Steak / Meat", watts: 1800 },
  };

  const APPLIANCE_SPECS = {
    ac: {
      id: "ac",
      name: "Air Conditioner",
      minTempC: 20,
      maxTempC: 24,
      defaultTempC: 22,
      ecoTempC: 24,
      ecoCapWatts: 800,
      minWatts: 0,
      maxWatts: 2300,
    },
    fridge: {
      id: "fridge",
      name: "Refrigerator",
      minLevel: 1,
      maxLevel: 5,
      defaultLevel: 3,
      ecoLevel: 1,
      ecoCapWatts: 100,
      minWatts: 0,
      maxWatts: 360,
    },
    fryer: {
      id: "fryer",
      name: "Air Fryer",
      defaultPresetId: "off",
      defaultOnPresetId: "chicken",
      minWatts: 0,
      maxWatts: 1800,
    },
  };

  const OVERLOAD_DELAY_MIN = 1;
  const OVERLOAD_DELAY_MAX = 60;

  const DEFAULT_CONFIG = {
    thresholdWatts: 3000,
    voltageRef: 230,
    samplingIntervalSec: 2,
    simulationMode: "manual", // "manual" | "auto"
    autoLoadShedding: false,
    tariffRate: 0.29, // DEWA Green Slab (0.23 + 0.06 fuel surcharge) in AED/kWh
    overloadDelaySec: 5,
  };

  const TARIFF_MIN = 0.01;
  const TARIFF_MAX = 2.0;
  const DEWA_SLAB_VALUES = ["0.29", "0.34", "0.38", "0.44"];

  const NEAR_THRESHOLD_RATIO = 0.85; // Yellow warning at >= 85% of Overload Threshold
  const GAUGE_SCALE_FACTOR = 1.25;   // Gauge spans 0..125% of threshold (80% arc = limit)
  const MAX_CHART_POINTS = 30;
  const MAX_LOG_ENTRIES = 25;

  /* ========================================================================
     2. Central Application State
     ======================================================================== */
  const state = {
    appliances: {
      ac: {
        enabled: true,
        tempC: APPLIANCE_SPECS.ac.defaultTempC,
        lastActiveTempC: APPLIANCE_SPECS.ac.defaultTempC,
        watts: AC_TEMP_PRESETS[APPLIANCE_SPECS.ac.defaultTempC].watts,
        lastActiveWatts: AC_TEMP_PRESETS[APPLIANCE_SPECS.ac.defaultTempC].watts,
        ecoMode: false,
        customWatts: false,
        preEcoTempC: APPLIANCE_SPECS.ac.defaultTempC,
      },
      fridge: {
        enabled: true,
        level: APPLIANCE_SPECS.fridge.defaultLevel,
        lastActiveLevel: APPLIANCE_SPECS.fridge.defaultLevel,
        watts: FRIDGE_LEVEL_PRESETS[APPLIANCE_SPECS.fridge.defaultLevel].watts,
        lastActiveWatts: FRIDGE_LEVEL_PRESETS[APPLIANCE_SPECS.fridge.defaultLevel].watts,
        customWatts: false,
      },
      fryer: {
        enabled: false,
        presetId: APPLIANCE_SPECS.fryer.defaultPresetId,
        lastActivePresetId: APPLIANCE_SPECS.fryer.defaultOnPresetId,
        watts: 0,
        lastActiveWatts: FRYER_FOOD_PRESETS[APPLIANCE_SPECS.fryer.defaultOnPresetId].watts,
        customWatts: false,
      },
    },
    openOrder: ["ac", "fridge"],
    lastOpenedAppliance: "fridge",
    config: { ...DEFAULT_CONFIG },
    tariffSelection: "0.29",
    sessionKwh: 0,
    sessionCostAed: 0,
    history: [],
    packetCount: 0,
    lastZone: null, // Tracks transitions across "normal" | "near" | "overload"
    overloadPhase: "idle", // "idle" | "countdown" | "alarm"
    overloadElapsedSec: 0,
    overloadRemainingSec: 0,
    overloadTriggeredSec: DEFAULT_CONFIG.overloadDelaySec,
    overloadTimerId: null,
    autoShedNotice: null,
    alarmLatchedNotice: null,
    alarmDismissed: false,
    alarmMuted: false,
    eventLog: [],
    autoTimerId: null,
  };

  /* ========================================================================
     3. Utility & Input Validation Helpers
     ======================================================================== */
  function clamp(value, min, max) {
    if (!Number.isFinite(value)) return min;
    return Math.min(Math.max(value, min), max);
  }

  /**
   * Sanitizes numeric inputs against finite bounds [min, max].
   * Supports integer (decimals = 0) and decimal (e.g. tariff decimals = 2) inputs.
   */
  function sanitizeNumericInput(rawValue, min, max, fallback, label, decimals = 0, badInput = false) {
    const trimmed = String(rawValue ?? "").trim();
    const factor = Math.pow(10, decimals);
    const fmt = (n) => (decimals > 0 ? n.toFixed(decimals) : formatNumber(n));

    if (badInput) {
      return {
        value: fallback,
        adjusted: true,
        notice: `${label}: Invalid non-numeric input reset to ${fmt(fallback)}.`,
      };
    }

    if (trimmed === "") {
      return {
        value: fallback,
        adjusted: true,
        notice: `${label}: Empty input restored to ${fmt(fallback)}.`,
      };
    }

    const parsed = Number(trimmed);
    if (!Number.isFinite(parsed)) {
      return {
        value: fallback,
        adjusted: true,
        notice: `${label}: Non-numeric input "${trimmed}" reset to ${fmt(fallback)}.`,
      };
    }

    if (parsed < min) {
      return {
        value: min,
        adjusted: true,
        notice: `${label}: Input (${parsed}) is below minimum (${fmt(min)}); clamped to ${fmt(min)}.`,
      };
    }

    if (parsed > max) {
      return {
        value: max,
        adjusted: true,
        notice: `${label}: Input (${fmt(parsed)}) exceeds valid range (${fmt(min)}–${fmt(max)}); clamped to ${fmt(max)}.`,
      };
    }

    return {
      value: Math.round(parsed * factor) / factor,
      adjusted: false,
      notice: null,
    };
  }

  let validationTimerId = null;

  function showValidationNotice(message) {
    if (!dom["validation-banner"] || !dom["validation-message"]) return;
    dom["validation-message"].textContent = message;
    dom["validation-banner"].classList.remove("hidden");

    if (validationTimerId !== null) {
      window.clearTimeout(validationTimerId);
    }
    validationTimerId = window.setTimeout(() => {
      hideValidationNotice();
    }, 5000);
  }

  function hideValidationNotice() {
    if (!dom["validation-banner"]) return;
    dom["validation-banner"].classList.add("hidden");
    if (validationTimerId !== null) {
      window.clearTimeout(validationTimerId);
      validationTimerId = null;
    }
  }

  function formatNumber(num) {
    if (!Number.isFinite(num)) return "0";
    return Math.round(num).toLocaleString("en-US");
  }

  function formatTime(date) {
    return date.toLocaleTimeString([], {
      hour12: false,
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
    });
  }

  function markAppliancePowerState(applianceId, wasEnabled, isEnabled) {
    if (!wasEnabled && isEnabled) {
      state.openOrder = state.openOrder.filter((id) => id !== applianceId);
      state.openOrder.push(applianceId);
      state.lastOpenedAppliance = applianceId;
    } else if (wasEnabled && !isEnabled) {
      state.openOrder = state.openOrder.filter((id) => id !== applianceId);
      if (state.lastOpenedAppliance === applianceId) {
        state.lastOpenedAppliance =
          state.openOrder.length > 0 ? state.openOrder[state.openOrder.length - 1] : null;
      }
    }
  }

  /**
   * Appends a structured snapshot row to the IoT Telemetry & Action Log table.
   */
  function appendTelemetryLog(metrics, actionTaken, tone) {
    state.eventLog.unshift({
      time: formatTime(new Date()),
      acW: Math.round(metrics.acWatts),
      fridgeW: Math.round(metrics.fridgeWatts),
      fryerW: Math.round(metrics.fryerWatts),
      totalW: Math.round(metrics.totalWatts),
      action: actionTaken,
      tone: tone || "normal", // "normal" | "near" | "alert" | "shed"
    });
    if (state.eventLog.length > MAX_LOG_ENTRIES) {
      state.eventLog.length = MAX_LOG_ENTRIES;
    }
  }

  /* ========================================================================
     4. Telemetry, Overload State Machine & Decision Rule Engine
     ======================================================================== */
  const OverloadTimer = {
    start() {
      this.stop();
      state.overloadTimerId = window.setInterval(() => {
        if (state.overloadPhase !== "countdown") {
          this.stop();
          return;
        }

        const current = TelemetryEngine.computeMetrics();
        if (!current.isOverload) {
          updateAll(false);
          return;
        }

        state.overloadElapsedSec += 1;
        state.overloadRemainingSec = Math.max(
          0,
          state.config.overloadDelaySec - state.overloadElapsedSec
        );

        if (state.overloadRemainingSec <= 0) {
          this.stop();
          updateAll(true);
        } else {
          renderDashboard(current);
        }
      }, 1000);
    },

    stop() {
      if (state.overloadTimerId !== null) {
        window.clearInterval(state.overloadTimerId);
        state.overloadTimerId = null;
      }
    },
  };

  const TelemetryEngine = {
    /**
     * Computes Total Consumption = AC + Refrigerator + Air Fryer (in W & kW),
     * derived line current (I = P / V), and 3-tier threshold zone.
     */
    computeMetrics() {
      const acWatts = state.appliances.ac.enabled ? state.appliances.ac.watts : 0;
      const fridgeWatts = state.appliances.fridge.enabled ? state.appliances.fridge.watts : 0;
      const fryerWatts = state.appliances.fryer.enabled ? state.appliances.fryer.watts : 0;

      const totalWatts = acWatts + fridgeWatts + fryerWatts;
      const totalKw = totalWatts / 1000;
      const voltage = state.config.voltageRef;
      const totalCurrentA = voltage > 0 ? totalWatts / voltage : 0;
      const threshold = state.config.thresholdWatts;
      const nearThresholdWatts = Math.round(threshold * NEAR_THRESHOLD_RATIO);

      const isOverload = totalWatts > threshold;
      const isNearThreshold = !isOverload && totalWatts >= nearThresholdWatts;
      const healthZone = isOverload ? "overload" : isNearThreshold ? "near" : "normal";
      const loadRatio = threshold > 0 ? (totalWatts / threshold) * 100 : 0;

      const tariffRate = Number.isFinite(state.config.tariffRate)
        ? state.config.tariffRate
        : DEFAULT_CONFIG.tariffRate;
      const hourlyCostAed = totalKw * tariffRate;
      const monthlyCostAed = totalKw * 24 * 30 * tariffRate;

      return {
        acWatts,
        fridgeWatts,
        fryerWatts,
        totalWatts,
        totalKw,
        voltage,
        totalCurrentA,
        threshold,
        nearThresholdWatts,
        isOverload,
        isNearThreshold,
        healthZone,
        loadRatio,
        tariffRate,
        hourlyCostAed,
        monthlyCostAed,
      };
    },

    /**
     * Returns a concise human-readable description of an appliance's active setting.
     */
    describeApplianceForLog(applianceId) {
      if (applianceId === "ac") {
        const ac = state.appliances.ac;
        const modeText = ac.customWatts
          ? `${formatNumber(ac.watts)} W`
          : `${ac.tempC}°C${ac.ecoMode ? " Eco" : ""} ${formatNumber(ac.watts)} W`;
        return `Air Conditioner ON (${modeText})`;
      }
      if (applianceId === "fridge") {
        const fridge = state.appliances.fridge;
        const modeText = fridge.customWatts
          ? `${formatNumber(fridge.watts)} W`
          : `Level ${fridge.level} ${formatNumber(fridge.watts)} W`;
        return `Refrigerator ON (${modeText})`;
      }
      if (applianceId === "fryer") {
        const fryer = state.appliances.fryer;
        const preset = FRYER_FOOD_PRESETS[fryer.presetId];
        const modeText =
          !fryer.customWatts && preset && preset.id !== "off"
            ? `${preset.shortLabel} ${formatNumber(fryer.watts)} W`
            : `${formatNumber(fryer.watts)} W`;
        return `Air Fryer ON (${modeText})`;
      }
      return applianceId;
    },

    /**
     * Switches any appliance OFF while preserving its previous active preset/setting.
     */
    shedApplianceOff(applianceId, sourceLabel, silentLog = false) {
      if (applianceId === "fryer") {
        const fryer = state.appliances.fryer;
        if (!fryer.enabled && fryer.watts === 0) return false;
        if (fryer.presetId && fryer.presetId !== "off" && fryer.presetId !== "custom") {
          fryer.lastActivePresetId = fryer.presetId;
        }
        if (fryer.watts > 0) fryer.lastActiveWatts = fryer.watts;
        const previousWatts = fryer.watts;
        const wasEnabled = fryer.enabled;
        fryer.enabled = false;
        fryer.presetId = "off";
        fryer.watts = 0;
        fryer.customWatts = false;
        markAppliancePowerState("fryer", wasEnabled, false);
        if (!silentLog) {
          const updated = this.computeMetrics();
          appendTelemetryLog(
            updated,
            `Eco-Relay (${sourceLabel}): Air Fryer switched OFF (-${formatNumber(previousWatts)} W)`,
            "shed"
          );
        }
        return true;
      }

      if (applianceId === "ac") {
        const ac = state.appliances.ac;
        if (!ac.enabled && ac.watts === 0) return false;
        ac.lastActiveTempC = ac.tempC;
        if (ac.watts > 0) ac.lastActiveWatts = ac.watts;
        const previousWatts = ac.watts;
        const wasEnabled = ac.enabled;
        ac.enabled = false;
        ac.watts = 0;
        ac.ecoMode = false;
        ac.customWatts = false;
        markAppliancePowerState("ac", wasEnabled, false);
        if (!silentLog) {
          const updated = this.computeMetrics();
          appendTelemetryLog(
            updated,
            `Eco-Relay (${sourceLabel}): Air Conditioner switched OFF (-${formatNumber(previousWatts)} W)`,
            "shed"
          );
        }
        return true;
      }

      if (applianceId === "fridge") {
        const fridge = state.appliances.fridge;
        if (!fridge.enabled && fridge.watts === 0) return false;
        fridge.lastActiveLevel = fridge.level;
        if (fridge.watts > 0) fridge.lastActiveWatts = fridge.watts;
        const previousWatts = fridge.watts;
        const wasEnabled = fridge.enabled;
        fridge.enabled = false;
        fridge.watts = 0;
        fridge.customWatts = false;
        markAppliancePowerState("fridge", wasEnabled, false);
        if (!silentLog) {
          const updated = this.computeMetrics();
          appendTelemetryLog(
            updated,
            `Eco-Relay (${sourceLabel}): Refrigerator switched OFF (-${formatNumber(previousWatts)} W)`,
            "shed"
          );
        }
        return true;
      }

      return false;
    },

    /**
     * Switches the Air Fryer OFF while preserving its previous active food preset.
     */
    shedAirFryer(sourceLabel, silentLog = false) {
      return this.shedApplianceOff("fryer", sourceLabel, silentLog);
    },

    /**
     * Switches the Air Conditioner to 24°C Eco Mode (800 W).
     */
    enableAcEcoMode(sourceLabel, silentLog = false, onlyIfAboveEco = false) {
      const ac = state.appliances.ac;
      const ecoTemp = APPLIANCE_SPECS.ac.ecoTempC;
      const ecoWatts = AC_TEMP_PRESETS[ecoTemp].watts;

      if (!ac.enabled) return false;
      if (onlyIfAboveEco && ac.watts <= ecoWatts) return false;
      if (!onlyIfAboveEco && ac.ecoMode && ac.tempC === ecoTemp && ac.watts <= ecoWatts && !ac.customWatts) {
        return false;
      }

      const previousWatts = ac.watts;
      if (!ac.ecoMode && ac.tempC < ecoTemp) {
        ac.preEcoTempC = ac.tempC;
      }
      ac.ecoMode = true;
      ac.tempC = ecoTemp;
      ac.lastActiveTempC = ecoTemp;
      ac.watts = ecoWatts;
      ac.lastActiveWatts = ecoWatts;
      ac.customWatts = false;

      if (!silentLog) {
        const delta = Math.max(0, previousWatts - ac.watts);
        const updated = this.computeMetrics();
        appendTelemetryLog(
          updated,
          `Eco-Relay (${sourceLabel}): AC set to 24°C Eco Mode (${ecoWatts} W` +
            (delta > 0 ? `, -${formatNumber(delta)} W)` : ")"),
          "shed"
        );
      }
      return true;
    },

    /**
     * Steps the Refrigerator down to Level 1 Light Cool / Eco Mode (100 W).
     */
    enableFridgeEcoMode(sourceLabel, silentLog = false) {
      const fridge = state.appliances.fridge;
      const ecoLevel = APPLIANCE_SPECS.fridge.ecoLevel;
      const ecoWatts = FRIDGE_LEVEL_PRESETS[ecoLevel].watts;

      if (!fridge.enabled || fridge.watts <= ecoWatts) {
        return false;
      }

      const previousWatts = fridge.watts;
      fridge.level = ecoLevel;
      fridge.lastActiveLevel = ecoLevel;
      fridge.watts = ecoWatts;
      fridge.lastActiveWatts = ecoWatts;
      fridge.customWatts = false;

      if (!silentLog) {
        const delta = Math.max(0, previousWatts - fridge.watts);
        const updated = this.computeMetrics();
        appendTelemetryLog(
          updated,
          `Eco-Relay (${sourceLabel}): Refrigerator set to Level 1 (${ecoWatts} W` +
            (delta > 0 ? `, -${formatNumber(delta)} W)` : ")"),
          "shed"
        );
      }
      return true;
    },

    /**
     * Priority Auto-Eco Load-Shedding:
     * Keeps the most recently opened appliance running at its chosen setting and
     * reduces OTHER active appliances into Eco Mode first:
     *   1. AC -> 24°C Eco Mode (800 W) if ON and > 800 W
     *   2. Fridge -> Level 1 (100 W) if still > Limit
     *   3. Only turns OFF the newly opened appliance as a last resort if still > Limit.
     */
    executeAutoLoadShedding(metrics, sustainedSec) {
      const peakWatts = metrics.totalWatts;
      const delayUsed = Math.max(
        1,
        sustainedSec || state.overloadTriggeredSec || state.config.overloadDelaySec
      );

      let priorityId =
        state.lastOpenedAppliance && state.appliances[state.lastOpenedAppliance]?.enabled
          ? state.lastOpenedAppliance
          : null;
      if (!priorityId) {
        for (let i = state.openOrder.length - 1; i >= 0; i--) {
          const candidate = state.openOrder[i];
          if (state.appliances[candidate]?.enabled) {
            priorityId = candidate;
            break;
          }
        }
      }

      const priorityLabel = priorityId ? this.describeApplianceForLog(priorityId) : null;
      const ecoSteps = [];
      let priorityEcoReduced = false;
      let updated = this.computeMetrics();

      // 1. Reduce OTHER active Eco-capable appliances first
      if (priorityId !== "ac" && updated.isOverload) {
        if (this.enableAcEcoMode("Auto-Eco", true, true)) {
          ecoSteps.push("set AC to 24°C Eco (800 W)");
          updated = this.computeMetrics();
        }
      }

      if (priorityId !== "fridge" && updated.isOverload) {
        if (this.enableFridgeEcoMode("Auto-Eco", true)) {
          ecoSteps.push("set Refrigerator to Level 1 (100 W)");
          updated = this.computeMetrics();
        }
      }

      // If the priority appliance itself was AC or Fridge and total is still > Limit,
      // step its own Eco mode before resorting to turning it OFF
      if (priorityId === "ac" && updated.isOverload) {
        if (this.enableAcEcoMode("Auto-Eco", true, true)) {
          priorityEcoReduced = true;
          ecoSteps.push("stepped AC to 24°C Eco (800 W)");
          updated = this.computeMetrics();
        }
      } else if (priorityId === "fridge" && updated.isOverload) {
        if (this.enableFridgeEcoMode("Auto-Eco", true)) {
          priorityEcoReduced = true;
          ecoSteps.push("stepped Refrigerator to Level 1 (100 W)");
          updated = this.computeMetrics();
        }
      }

      // 2. Last resort: switch OFF the newly opened appliance if load still exceeds Limit
      const shutOffSteps = [];
      let priorityShutOff = false;
      if (updated.isOverload && priorityId && state.appliances[priorityId]?.enabled) {
        const prevW = state.appliances[priorityId].watts;
        if (this.shedApplianceOff(priorityId, "Auto-Eco", true)) {
          priorityShutOff = true;
          shutOffSteps.push(
            `switched ${APPLIANCE_SPECS[priorityId].name} OFF (-${formatNumber(prevW)} W, last resort)`
          );
          updated = this.computeMetrics();
        }
      }

      // Extra safety fallback if load still exceeds a very low threshold
      if (updated.isOverload) {
        ["fryer", "ac", "fridge"].forEach((fallbackId) => {
          if (updated.isOverload && state.appliances[fallbackId]?.enabled) {
            const prevW = state.appliances[fallbackId].watts;
            if (this.shedApplianceOff(fallbackId, "Auto-Eco", true)) {
              shutOffSteps.push(
                `switched ${APPLIANCE_SPECS[fallbackId].name} OFF (-${formatNumber(prevW)} W)`
              );
              updated = this.computeMetrics();
            }
          }
        });
      }

      const allSteps = [...ecoSteps, ...shutOffSteps];
      if (allSteps.length > 0) {
        let summary;
        if (
          priorityId &&
          !priorityShutOff &&
          !priorityEcoReduced &&
          state.appliances[priorityId]?.enabled
        ) {
          summary = `Auto-Eco after ${delayUsed}s: Kept ${priorityLabel}, ${allSteps.join(", ")}`;
        } else {
          summary = `Auto-Eco after ${delayUsed}s: ${allSteps.join(", ")}`;
        }

        appendTelemetryLog(updated, summary, "shed");

        state.autoShedNotice = {
          peakWatts,
          resultingWatts: updated.totalWatts,
          threshold: updated.threshold,
          actions: summary,
          resolved: !updated.isOverload,
        };
        state.alarmLatchedNotice = {
          threshold: updated.threshold,
          delaySec: delayUsed,
          peakWatts,
          resultingWatts: updated.totalWatts,
          actions: summary,
        };
      }

      if (!updated.isOverload) {
        state.overloadPhase = "idle";
        state.overloadElapsedSec = 0;
        state.overloadRemainingSec = 0;
        if (!state.alarmMuted) {
          AlarmAudio.playSingleAlertBeep();
        }
      }

      return updated;
    },

    /**
     * Transitions from Phase 1 (Countdown) into Phase 2 (Sustained Overload Alarm).
     */
    triggerSustainedOverloadAlarm(metrics) {
      OverloadTimer.stop();
      const sustainedSec = Math.max(1, state.overloadElapsedSec || state.config.overloadDelaySec);
      state.overloadPhase = "alarm";
      state.overloadTriggeredSec = sustainedSec;
      state.alarmDismissed = false;

      appendTelemetryLog(
        metrics,
        `Overload timer (${sustainedSec}s) expired — OVERLOAD ALERT triggered (> ${formatNumber(metrics.threshold)} W)`,
        "alert"
      );

      if (state.config.autoLoadShedding) {
        return this.executeAutoLoadShedding(metrics, sustainedSec);
      }
      return metrics;
    },

    /**
     * Evaluates the 2-phase overload state machine, normal/near threshold crossings,
     * and Auto Load-Shedding actions.
     */
    evaluateControlRules() {
      let metrics = this.computeMetrics();
      const prevZone = state.lastZone;

      if (metrics.isOverload) {
        if (state.overloadPhase === "idle") {
          state.alarmDismissed = false;
          state.alarmLatchedNotice = null;
          state.autoShedNotice = null;
          state.overloadPhase = "countdown";
          state.overloadElapsedSec = 0;
          state.overloadRemainingSec = state.config.overloadDelaySec;

          appendTelemetryLog(
            metrics,
            `Overload detected (${formatNumber(metrics.totalWatts)} W > ${formatNumber(metrics.threshold)} W) — waiting ${state.config.overloadDelaySec}s before alarm & auto-eco`,
            "near"
          );
          OverloadTimer.start();
        } else if (state.overloadPhase === "countdown") {
          state.overloadRemainingSec = Math.max(
            0,
            state.config.overloadDelaySec - state.overloadElapsedSec
          );
          if (state.overloadRemainingSec <= 0) {
            metrics = this.triggerSustainedOverloadAlarm(metrics);
          }
        } else if (state.overloadPhase === "alarm" && state.config.autoLoadShedding) {
          metrics = this.executeAutoLoadShedding(metrics, state.overloadTriggeredSec);
        }
      } else {
        if (state.overloadPhase === "countdown") {
          OverloadTimer.stop();
          appendTelemetryLog(
            metrics,
            `Overload cleared (${formatNumber(metrics.totalWatts)} W <= ${formatNumber(metrics.threshold)} W) — ${state.overloadElapsedSec}s/${state.config.overloadDelaySec}s countdown cancelled`,
            "normal"
          );
          state.overloadPhase = "idle";
          state.overloadElapsedSec = 0;
          state.overloadRemainingSec = 0;
        } else if (state.overloadPhase === "alarm") {
          OverloadTimer.stop();
          appendTelemetryLog(
            metrics,
            `Overload resolved (${formatNumber(metrics.totalWatts)} W <= ${formatNumber(metrics.threshold)} W) — Alarm & Eco-Relay cleared`,
            "normal"
          );
          state.overloadPhase = "idle";
          state.overloadElapsedSec = 0;
          state.overloadRemainingSec = 0;
          state.alarmDismissed = false;
        } else if (prevZone !== null && metrics.healthZone !== prevZone) {
          if (metrics.healthZone === "near") {
            appendTelemetryLog(
              metrics,
              `Crossed >= 85% Near Threshold (${formatNumber(metrics.nearThresholdWatts)} W)`,
              "near"
            );
          } else if (metrics.healthZone === "normal") {
            appendTelemetryLog(
              metrics,
              `Returned to Normal (< 85% of ${formatNumber(metrics.threshold)} W limit)`,
              "normal"
            );
          }
        }
      }

      state.lastZone = metrics.healthZone;
      return metrics;
    },

    /**
     * Builds the simulated Wi-Fi / MQTT JSON telemetry packet (CLO4).
     */
    buildMqttPacket(metrics) {
      const ac = state.appliances.ac;
      const fridge = state.appliances.fridge;
      const fryer = state.appliances.fryer;
      const isAlarmActive = state.overloadPhase === "alarm" && metrics.isOverload;
      const isCountdownActive = state.overloadPhase === "countdown" && metrics.isOverload;

      const relayState = isAlarmActive
        ? "ACTIVE_LOAD_SHEDDING"
        : state.autoShedNotice
          ? "AUTO_SHED_TRIPPED"
          : isCountdownActive
            ? "ARMED_COUNTDOWN"
            : "STANDBY";

      const systemStatus = isAlarmActive
        ? "OVERLOAD ALERT"
        : isCountdownActive
          ? "OVERLOAD COUNTDOWN"
          : "NORMAL";

      const fryerPreset = FRYER_FOOD_PRESETS[fryer.presetId] || FRYER_FOOD_PRESETS.off;
      const fridgePreset =
        FRIDGE_LEVEL_PRESETS[fridge.level] || FRIDGE_LEVEL_PRESETS[APPLIANCE_SPECS.fridge.defaultLevel];

      return {
        device_id: "esp32-smartiot-01",
        timestamp: new Date().toISOString(),
        sensors_modeled: ["SCT-013 (Current)", "ZMPT101B (Voltage)"],
        telemetry_mode: "LOCAL_BROWSER_SIMULATION",
        sampling_interval_s: state.config.samplingIntervalSec,
        simulation_mode: state.config.simulationMode,
        line_voltage_v: metrics.voltage,
        line_current_a: Number(metrics.totalCurrentA.toFixed(2)),
        total_power_w: Math.round(metrics.totalWatts),
        total_power_kw: Number(metrics.totalKw.toFixed(3)),
        tariff_aed_per_kwh: Number(metrics.tariffRate.toFixed(2)),
        live_cost_aed_per_hr: Number(metrics.hourlyCostAed.toFixed(2)),
        projected_monthly_cost_aed: Number(metrics.monthlyCostAed.toFixed(2)),
        session_energy_kwh: Number(state.sessionKwh.toFixed(4)),
        session_cost_aed: Number(state.sessionCostAed.toFixed(4)),
        overload_threshold_w: metrics.threshold,
        overload_delay_s: state.config.overloadDelaySec,
        overload_countdown_s: isCountdownActive
          ? state.overloadRemainingSec
          : isAlarmActive
            ? 0
            : null,
        overload_phase: state.overloadPhase.toUpperCase(),
        threshold_zone: metrics.healthZone.toUpperCase(),
        status: systemStatus,
        overload_alert: isAlarmActive,
        alarm_muted: state.alarmMuted,
        last_opened_appliance: state.lastOpenedAppliance,
        virtual_eco_relay: relayState,
        appliances_w: {
          air_conditioner: Math.round(metrics.acWatts),
          air_conditioner_temp_c: ac.enabled ? ac.tempC : null,
          air_conditioner_eco_mode: ac.enabled && ac.ecoMode,
          refrigerator: Math.round(metrics.fridgeWatts),
          refrigerator_level: fridge.enabled ? fridge.level : null,
          refrigerator_mode: fridge.enabled
            ? fridge.customWatts
              ? `Custom (${Math.round(metrics.fridgeWatts)} W)`
              : fridgePreset.label
            : "OFF",
          air_fryer: Math.round(metrics.fryerWatts),
          air_fryer_preset: fryer.enabled
            ? fryer.customWatts
              ? `Custom (${Math.round(metrics.fryerWatts)} W)`
              : fryerPreset.label
            : FRYER_FOOD_PRESETS.off.label,
        },
      };
    },
  };

  /* ========================================================================
     5. Live Auto-Simulation Fluctuation Generator
     ======================================================================== */
  const SensorSimulator = {
    stepSimulation() {
      const ac = state.appliances.ac;
      if (ac.enabled) {
        const nominal = ac.customWatts
          ? ac.lastActiveWatts
          : (AC_TEMP_PRESETS[ac.tempC] || AC_TEMP_PRESETS[APPLIANCE_SPECS.ac.defaultTempC]).watts;
        const maxBound = ac.ecoMode ? APPLIANCE_SPECS.ac.ecoCapWatts : APPLIANCE_SPECS.ac.maxWatts;
        const minBound = Math.max(400, nominal - 80);
        const delta = Math.round((Math.random() - 0.5) * 90);
        ac.watts = clamp(nominal + delta, minBound, Math.min(maxBound, nominal + 80));
        if (!ac.customWatts) {
          ac.lastActiveWatts = ac.watts;
        }
      }

      const fridge = state.appliances.fridge;
      if (fridge.enabled) {
        const nominal = fridge.customWatts
          ? fridge.lastActiveWatts
          : (FRIDGE_LEVEL_PRESETS[fridge.level] || FRIDGE_LEVEL_PRESETS[APPLIANCE_SPECS.fridge.defaultLevel]).watts;
        const maxBound =
          fridge.level === APPLIANCE_SPECS.fridge.ecoLevel && !fridge.customWatts
            ? APPLIANCE_SPECS.fridge.ecoCapWatts
            : APPLIANCE_SPECS.fridge.maxWatts;
        const delta = Math.round((Math.random() - 0.5) * 28);
        fridge.watts = clamp(nominal + delta, Math.max(60, nominal - 25), Math.min(maxBound, nominal + 25));
        if (!fridge.customWatts) {
          fridge.lastActiveWatts = fridge.watts;
        }
      }

      const fryer = state.appliances.fryer;
      if (fryer.enabled) {
        const nominal = fryer.customWatts
          ? fryer.lastActiveWatts
          : (FRYER_FOOD_PRESETS[fryer.presetId] || FRYER_FOOD_PRESETS.chicken).watts;
        if (nominal > 0) {
          const delta = Math.round((Math.random() - 0.5) * 120);
          fryer.watts = clamp(
            nominal + delta,
            Math.max(300, nominal - 80),
            Math.min(APPLIANCE_SPECS.fryer.maxWatts, nominal + 80)
          );
          if (!fryer.customWatts) {
            fryer.lastActiveWatts = fryer.watts;
          }
        }
      }
    },

    startAutoLoop() {
      this.stopAutoLoop();
      const intervalMs = state.config.samplingIntervalSec * 1000;
      state.autoTimerId = window.setInterval(() => {
        this.stepSimulation();
        updateAll(true, null, true);
      }, intervalMs);
    },

    stopAutoLoop() {
      if (state.autoTimerId !== null) {
        window.clearInterval(state.autoTimerId);
        state.autoTimerId = null;
      }
    },
  };

  /* ========================================================================
     6. SVG Semicircular Power Gauge & Canvas Telemetry Chart Renderers
     ======================================================================== */
  const GaugeRenderer = {
    cx: 130,
    cy: 128,
    radius: 98,

    pointOnArc(fraction, radiusOverride) {
      const r = radiusOverride || this.radius;
      const angle = Math.PI * clamp(fraction, 0, 1);
      return {
        x: this.cx - r * Math.cos(angle),
        y: this.cy - r * Math.sin(angle),
      };
    },

    buildSubArc(startFrac, endFrac) {
      const p1 = this.pointOnArc(startFrac);
      const p2 = this.pointOnArc(endFrac);
      return `M ${p1.x.toFixed(2)} ${p1.y.toFixed(2)} A ${this.radius} ${this.radius} 0 0 1 ${p2.x.toFixed(2)} ${p2.y.toFixed(2)}`;
    },

    initStaticTracks() {
      const limitFrac = 1 / GAUGE_SCALE_FACTOR; // 0.80
      const nearFrac = NEAR_THRESHOLD_RATIO * limitFrac; // 0.68

      dom["gauge-zone-normal"].setAttribute("d", this.buildSubArc(0, nearFrac));
      dom["gauge-zone-near"].setAttribute("d", this.buildSubArc(nearFrac, limitFrac));
      dom["gauge-zone-overload"].setAttribute("d", this.buildSubArc(limitFrac, 1));

      const tickInner = this.pointOnArc(limitFrac, this.radius - 11);
      const tickOuter = this.pointOnArc(limitFrac, this.radius + 11);
      dom["gauge-threshold-tick"].setAttribute("x1", tickInner.x.toFixed(2));
      dom["gauge-threshold-tick"].setAttribute("y1", tickInner.y.toFixed(2));
      dom["gauge-threshold-tick"].setAttribute("x2", tickOuter.x.toFixed(2));
      dom["gauge-threshold-tick"].setAttribute("y2", tickOuter.y.toFixed(2));
    },

    update(metrics) {
      const gaugeMax = Math.max(1, metrics.threshold * GAUGE_SCALE_FACTOR);
      const fillFrac = clamp(metrics.totalWatts / gaugeMax, 0, 1);
      const totalLen = Math.PI * this.radius;

      const activeArc = dom["gauge-active-arc"];
      activeArc.style.strokeDasharray = `${totalLen.toFixed(2)}`;
      activeArc.style.strokeDashoffset = `${(totalLen * (1 - fillFrac)).toFixed(2)}`;

      dom["gauge-max-label"].textContent = `${formatNumber(gaugeMax)} W`;
      dom["tick-near-label"].textContent = `85% (${formatNumber(metrics.nearThresholdWatts)} W)`;
      dom["tick-limit-label"].textContent = `Limit (${formatNumber(metrics.threshold)} W)`;

      const headroomDiff = metrics.threshold - metrics.totalWatts;
      dom["gauge-headroom"].textContent =
        headroomDiff >= 0
          ? `${formatNumber(headroomDiff)} W headroom`
          : `+${formatNumber(Math.abs(headroomDiff))} W over limit`;

      const barFillPct = clamp((metrics.totalWatts / gaugeMax) * 100, 0, 100);
      const loadFill = dom["kpi-load-fill"];
      loadFill.style.width = `${barFillPct.toFixed(1)}%`;
      loadFill.className = `threshold-fill zone-${metrics.healthZone}`;
    },
  };

  const ChartRenderer = {
    draw(canvas, history, thresholdWatts, nearWatts) {
      if (!canvas) return;
      const rect = canvas.parentElement.getBoundingClientRect();
      if (rect.width === 0 || rect.height === 0) return;

      const dpr = window.devicePixelRatio || 1;
      const width = rect.width;
      const height = rect.height;

      if (canvas.width !== Math.round(width * dpr) || canvas.height !== Math.round(height * dpr)) {
        canvas.width = Math.round(width * dpr);
        canvas.height = Math.round(height * dpr);
      }

      const ctx = canvas.getContext("2d");
      ctx.save();
      ctx.scale(dpr, dpr);
      ctx.clearRect(0, 0, width, height);

      const pad = { top: 18, right: 16, bottom: 26, left: 54 };
      const plotW = Math.max(10, width - pad.left - pad.right);
      const plotH = Math.max(10, height - pad.top - pad.bottom);

      const maxPoint = history.reduce((acc, pt) => Math.max(acc, pt.totalWatts), 0);
      const yMax = Math.max(4000, Math.ceil((Math.max(maxPoint, thresholdWatts) * 1.15) / 500) * 500);
      const yToPx = (w) => pad.top + plotH - (w / yMax) * plotH;

      // Grid lines & Y-axis labels
      ctx.strokeStyle = "rgba(148, 163, 184, 0.12)";
      ctx.fillStyle = "#64748b";
      ctx.font = "11px ui-monospace, SFMono-Regular, Menlo, monospace";
      ctx.textAlign = "right";
      ctx.textBaseline = "middle";

      const gridSteps = 4;
      for (let i = 0; i <= gridSteps; i++) {
        const val = (yMax / gridSteps) * i;
        const y = yToPx(val);
        ctx.beginPath();
        ctx.moveTo(pad.left, y);
        ctx.lineTo(pad.left + plotW, y);
        ctx.stroke();
        ctx.fillText(`${Math.round(val)} W`, pad.left - 8, y);
      }

      // 85% Near Threshold dashed line (Yellow)
      const nearY = yToPx(nearWatts);
      ctx.save();
      ctx.strokeStyle = "rgba(245, 158, 11, 0.65)";
      ctx.lineWidth = 1.25;
      ctx.setLineDash([4, 4]);
      ctx.beginPath();
      ctx.moveTo(pad.left, nearY);
      ctx.lineTo(pad.left + plotW, nearY);
      ctx.stroke();
      ctx.restore();

      // 100% Overload Threshold dashed line (Red)
      const threshY = yToPx(thresholdWatts);
      ctx.save();
      ctx.strokeStyle = "rgba(239, 68, 68, 0.85)";
      ctx.lineWidth = 1.6;
      ctx.setLineDash([6, 5]);
      ctx.beginPath();
      ctx.moveTo(pad.left, threshY);
      ctx.lineTo(pad.left + plotW, threshY);
      ctx.stroke();
      ctx.restore();

      // Plot power series
      if (history.length > 0) {
        const count = history.length;
        const stepX = count > 1 ? plotW / (MAX_CHART_POINTS - 1) : 0;
        const startX = pad.left + (MAX_CHART_POINTS - count) * stepX;

        const points = history.map((pt, idx) => ({
          x: count === 1 ? pad.left + plotW : startX + idx * stepX,
          y: yToPx(pt.totalWatts),
          watts: pt.totalWatts,
          label: pt.label,
        }));

        const gradient = ctx.createLinearGradient(0, pad.top, 0, pad.top + plotH);
        gradient.addColorStop(0, "rgba(56, 189, 248, 0.28)");
        gradient.addColorStop(1, "rgba(56, 189, 248, 0.01)");

        ctx.beginPath();
        ctx.moveTo(points[0].x, pad.top + plotH);
        points.forEach((p) => ctx.lineTo(p.x, p.y));
        ctx.lineTo(points[points.length - 1].x, pad.top + plotH);
        ctx.closePath();
        ctx.fillStyle = gradient;
        ctx.fill();

        ctx.beginPath();
        points.forEach((p, idx) => {
          if (idx === 0) ctx.moveTo(p.x, p.y);
          else ctx.lineTo(p.x, p.y);
        });
        ctx.strokeStyle = "#38bdf8";
        ctx.lineWidth = 2.2;
        ctx.stroke();

        // Color-coded sample dots matching Normal / Near / Overload
        points.forEach((p, idx) => {
          let color = "#38bdf8";
          if (p.watts > thresholdWatts) color = "#ef4444";
          else if (p.watts >= nearWatts) color = "#f59e0b";

          ctx.beginPath();
          ctx.arc(p.x, p.y, idx === points.length - 1 ? 4.2 : 2.7, 0, Math.PI * 2);
          ctx.fillStyle = color;
          ctx.fill();
        });

        ctx.fillStyle = "#64748b";
        ctx.textBaseline = "top";
        if (points.length > 1) {
          ctx.textAlign = "left";
          ctx.fillText(points[0].label, pad.left, pad.top + plotH + 7);
        }
        ctx.textAlign = "right";
        ctx.fillText(points[points.length - 1].label, pad.left + plotW, pad.top + plotH + 7);
      }

      ctx.restore();
    },
  };

  /* ========================================================================
     6b. Overload Countdown / Alarm Banner, Web Audio Single-Beep & Tab Title
     ======================================================================== */
  const AlarmAudio = {
    audioCtx: null,
    intervalId: null,
    isRunning: false,
    hasPlayedCurrentCycle: false,
    activeVoices: new Set(),

    ensureContext() {
      if (this.audioCtx) return this.audioCtx;
      const AudioCtx = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtx) return null;
      try {
        this.audioCtx = new AudioCtx();
      } catch (_) {
        this.audioCtx = null;
      }
      return this.audioCtx;
    },

    unlock() {
      const ctx = this.ensureContext();
      if (!ctx) return null;
      if (ctx.state === "suspended") {
        ctx.resume()
          .then(() => {
            if (this.isRunning && !this.hasPlayedCurrentCycle && ctx.state === "running") {
              this.playBeepPulse();
            }
          })
          .catch(() => {});
      }
      return ctx;
    },

    scheduleTone(ctx, freqHz, startOffsetSec, durationSec) {
      const now = ctx.currentTime + startOffsetSec;
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();

      osc.type = "sine";
      osc.frequency.setValueAtTime(freqHz, now);

      gain.gain.setValueAtTime(0.0001, now);
      gain.gain.exponentialRampToValueAtTime(0.2, now + 0.008);
      gain.gain.setValueAtTime(0.2, now + Math.max(0.02, durationSec - 0.03));
      gain.gain.exponentialRampToValueAtTime(0.0001, now + durationSec);

      osc.connect(gain);
      gain.connect(ctx.destination);

      const voice = { osc, gain };
      this.activeVoices.add(voice);
      osc.onended = () => {
        this.activeVoices.delete(voice);
        try {
          osc.disconnect();
          gain.disconnect();
        } catch (_) {}
      };

      osc.start(now);
      osc.stop(now + durationSec + 0.01);
    },

    /**
     * Emits a double crisp 920 Hz beep pulse ("beep-beep") via Web Audio API OscillatorNode.
     */
    playBeepPulse() {
      const ctx = this.audioCtx;
      if (!ctx || ctx.state !== "running") {
        return;
      }
      this.hasPlayedCurrentCycle = true;
      try {
        this.scheduleTone(ctx, 920, 0, 0.14);
        this.scheduleTone(ctx, 920, 0.22, 0.14);
      } catch (_) {}
    },

    playSingleAlertBeep() {
      const ctx = this.unlock();
      if (!ctx) return;
      if (ctx.state === "running") {
        this.playBeepPulse();
      } else if (ctx.state === "suspended") {
        ctx.resume()
          .then(() => {
            if (ctx.state === "running") {
              this.playBeepPulse();
            }
          })
          .catch(() => {});
      }
    },

    start() {
      if (this.isRunning) return;
      this.isRunning = true;
      this.hasPlayedCurrentCycle = false;
      this.unlock();
      this.playBeepPulse();
      this.intervalId = window.setInterval(() => {
        this.playBeepPulse();
      }, 1400);
    },

    stop(forceClearVoices = false) {
      if (!this.isRunning && this.intervalId === null && !forceClearVoices) {
        return;
      }
      if (this.intervalId !== null) {
        window.clearInterval(this.intervalId);
        this.intervalId = null;
      }
      this.isRunning = false;
      this.hasPlayedCurrentCycle = false;

      const ctx = this.audioCtx;
      this.activeVoices.forEach((voice) => {
        try {
          if (ctx) {
            const now = ctx.currentTime;
            voice.gain.gain.cancelScheduledValues(now);
            voice.gain.gain.setValueAtTime(0.0001, now);
          }
          voice.osc.stop();
          voice.osc.disconnect();
          voice.gain.disconnect();
        } catch (_) {}
      });
      this.activeVoices.clear();
    },
  };

  const TabTitleAlert = {
    originalTitle: "SmartIOT — Smart Energy Monitoring & Load-Shedding Dashboard",
    intervalId: null,
    isFlashing: false,
    showAlertFrame: true,
    latestWatts: 0,
    latestThreshold: DEFAULT_CONFIG.thresholdWatts,

    captureOriginalTitle() {
      if (document.title) {
        this.originalTitle = document.title;
      }
    },

    formatWattageTitle() {
      return `${formatNumber(this.latestWatts)} W > ${formatNumber(this.latestThreshold)} W — SmartIOT`;
    },

    applyCurrentFrame() {
      document.title = this.showAlertFrame
        ? "⚠️ OVERLOAD ALERT!"
        : this.formatWattageTitle();
    },

    update(isAlarmActive, metrics) {
      if (!isAlarmActive) {
        this.stop();
        return;
      }

      this.latestWatts = metrics.totalWatts;
      this.latestThreshold = metrics.threshold;

      if (!this.isFlashing) {
        this.isFlashing = true;
        this.showAlertFrame = true;
        this.applyCurrentFrame();
        this.intervalId = window.setInterval(() => {
          this.showAlertFrame = !this.showAlertFrame;
          this.applyCurrentFrame();
        }, 1000);
      } else if (!this.showAlertFrame) {
        this.applyCurrentFrame();
      }
    },

    stop() {
      if (this.intervalId !== null) {
        window.clearInterval(this.intervalId);
        this.intervalId = null;
      }
      this.isFlashing = false;
      this.showAlertFrame = true;
      if (document.title !== this.originalTitle) {
        document.title = this.originalTitle;
      }
    },
  };

  function syncAlarmBannerOffset(isVisible) {
    const banner = dom["overload-alarm-banner"];
    if (!banner) return;
    if (isVisible) {
      const height = banner.offsetHeight;
      document.body.style.paddingTop = height > 0 ? `${height}px` : "";
    } else {
      document.body.style.paddingTop = "";
    }
  }

  function syncMuteControlsUI() {
    const muted = state.alarmMuted;
    const labelText = muted ? "Unmute Alarm" : "Mute Alarm";

    if (dom["btn-alarm-mute"]) {
      dom["btn-alarm-mute"].classList.toggle("is-muted", muted);
      dom["btn-alarm-mute"].setAttribute("aria-pressed", muted ? "true" : "false");
      dom["alarm-mute-label"].textContent = labelText;
      dom["alarm-mute-icon-on"].classList.toggle("hidden", muted);
      dom["alarm-mute-icon-off"].classList.toggle("hidden", !muted);
    }

    if (dom["btn-relay-mute-alarm"]) {
      dom["btn-relay-mute-alarm"].classList.toggle("is-muted", muted);
      dom["btn-relay-mute-alarm"].setAttribute("aria-pressed", muted ? "true" : "false");
      dom["relay-mute-label"].textContent = labelText;
      dom["relay-mute-icon-on"].classList.toggle("hidden", muted);
      dom["relay-mute-icon-off"].classList.toggle("hidden", !muted);
    }

    if (dom["btn-header-mute-alarm"]) {
      dom["btn-header-mute-alarm"].classList.toggle("is-muted", muted);
      dom["btn-header-mute-alarm"].setAttribute("aria-pressed", muted ? "true" : "false");
      dom["header-mute-label"].textContent = labelText;
      dom["header-mute-icon-on"].classList.toggle("hidden", muted);
      dom["header-mute-icon-off"].classList.toggle("hidden", !muted);
    }
  }

  function syncOverloadAlarm(metrics) {
    const isCountdown = state.overloadPhase === "countdown" && metrics.isOverload;
    const isActiveAlarm = state.overloadPhase === "alarm" && metrics.isOverload;
    const hasLatchedAutoShedAlarm = Boolean(state.alarmLatchedNotice) && !state.alarmDismissed;

    const showBanner =
      !state.alarmDismissed && (isCountdown || isActiveAlarm || hasLatchedAutoShedAlarm);
    const banner = dom["overload-alarm-banner"];

    if (banner) {
      banner.classList.remove("is-warning", "is-alarm", "is-protected");

      if (isCountdown) {
        banner.classList.add("is-warning");
        dom["alarm-banner-text"].textContent =
          `OVERLOAD DETECTED (${formatNumber(metrics.totalWatts)} W > ${formatNumber(metrics.threshold)} W) ` +
          `— waiting ${state.overloadRemainingSec}s before alarm & auto-eco...`;
        dom["alarm-banner-subtext"].textContent =
          `Reduce load to <= ${formatNumber(metrics.threshold)} W before the countdown reaches 0s to cancel.`;
        dom["alarm-banner-subtext"].classList.remove("hidden");
      } else if (isActiveAlarm || hasLatchedAutoShedAlarm) {
        const delaySec = isActiveAlarm
          ? state.overloadTriggeredSec || state.config.overloadDelaySec
          : state.alarmLatchedNotice.delaySec;
        const limitW = isActiveAlarm ? metrics.threshold : state.alarmLatchedNotice.threshold;

        if (hasLatchedAutoShedAlarm && !metrics.isOverload) {
          banner.classList.add("is-protected");
          dom["alarm-banner-text"].textContent =
            `AUTO-ECO PROTECTED: Overload exceeded ${formatNumber(limitW)} W for ${delaySec}s — Eco-Relay stabilized load!`;
          dom["alarm-banner-subtext"].textContent =
            `${state.alarmLatchedNotice.actions} (Total: ${formatNumber(state.alarmLatchedNotice.resultingWatts)} W <= ${formatNumber(limitW)} W).`;
        } else {
          banner.classList.add("is-alarm");
          const excessWatts = Math.max(0, Math.round(metrics.totalWatts - metrics.threshold));
          dom["alarm-banner-text"].textContent =
            `OVERLOAD ALERT: Circuit overload (${formatNumber(metrics.totalWatts)} W) exceeded ${formatNumber(limitW)} W for ${delaySec}s!` +
            (state.alarmMuted ? " [MUTED]" : "");
          dom["alarm-banner-subtext"].textContent =
            `Live draw: ${formatNumber(metrics.totalWatts)} W (+${formatNumber(excessWatts)} W above threshold). ` +
            (state.alarmMuted ? "Audio muted — visual OVERLOAD ALERT remains active." : "Audio alarm active (1.2s pulse).");
        }
        dom["alarm-banner-subtext"].classList.remove("hidden");
      } else {
        dom["alarm-banner-subtext"].classList.add("hidden");
      }

      const fryerOff = !state.appliances.fryer.enabled || metrics.fryerWatts === 0;
      dom["btn-alarm-shed-fryer"].disabled = fryerOff;
      dom["btn-alarm-shed-fryer"].title = fryerOff
        ? "Air Fryer is already OFF"
        : "Immediately switch Air Fryer OFF to shed load";

      const acAlreadyEco =
        !state.appliances.ac.enabled ||
        (state.appliances.ac.ecoMode &&
          state.appliances.ac.tempC === APPLIANCE_SPECS.ac.ecoTempC &&
          metrics.acWatts <= APPLIANCE_SPECS.ac.ecoCapWatts &&
          !state.appliances.ac.customWatts);
      dom["btn-alarm-shed-ac-eco"].disabled = acAlreadyEco;
      dom["btn-alarm-shed-ac-eco"].title = acAlreadyEco
        ? "AC is OFF or already at 24°C Eco Mode"
        : "Switch Air Conditioner to 24°C Eco Mode (800 W)";

      banner.classList.toggle("is-visible", showBanner);
      banner.setAttribute("aria-hidden", showBanner ? "false" : "true");
      syncAlarmBannerOffset(showBanner);
    }

    syncMuteControlsUI();

    const shouldBeep = isActiveAlarm && !state.alarmMuted && !state.alarmDismissed;
    if (shouldBeep) {
      AlarmAudio.start();
    } else {
      AlarmAudio.stop(false);
    }

    TabTitleAlert.update(isActiveAlarm, metrics);
  }

  /* ========================================================================
     7. DOM Cache & UI Rendering
     ======================================================================== */
  const dom = {};

  function cacheDom() {
    const ids = [
      "overload-alarm-banner",
      "alarm-banner-text",
      "alarm-banner-subtext",
      "btn-alarm-shed-fryer",
      "btn-alarm-shed-ac-eco",
      "btn-alarm-mute",
      "alarm-mute-icon-on",
      "alarm-mute-icon-off",
      "alarm-mute-label",
      "btn-alarm-dismiss",
      "sim-mode-pill",
      "sim-mode-pill-text",
      "btn-header-mute-alarm",
      "header-mute-icon-on",
      "header-mute-icon-off",
      "header-mute-label",
      "btn-preset-overload",
      "btn-reset-defaults",
      "validation-banner",
      "validation-message",
      "btn-dismiss-validation",
      "gauge-card",
      "gauge-zone-badge",
      "gauge-zone-normal",
      "gauge-zone-near",
      "gauge-zone-overload",
      "gauge-active-arc",
      "gauge-threshold-tick",
      "gauge-max-label",
      "tick-near-label",
      "tick-limit-label",
      "gauge-headroom",
      "kpi-total-watts",
      "kpi-total-kw",
      "kpi-total-amps",
      "kpi-load-percent",
      "kpi-load-fill",
      "kpi-threshold-label",
      "kpi-status-card",
      "kpi-status-pill",
      "kpi-system-status",
      "kpi-status-detail",
      "kpi-alert-card",
      "kpi-alert-state",
      "kpi-alert-detail",
      "kpi-relay-card",
      "kpi-relay-state",
      "kpi-relay-detail",
      "kpi-cost-card",
      "kpi-cost-rate-badge",
      "kpi-cost-hourly",
      "kpi-cost-monthly",
      "kpi-session-energy",
      "kpi-session-cost",
      "relay-panel",
      "relay-badge",
      "relay-message",
      "auto-shed-toggle",
      "btn-shed-fryer",
      "btn-shed-ac-eco",
      "btn-relay-mute-alarm",
      "relay-mute-icon-on",
      "relay-mute-icon-off",
      "relay-mute-label",
      "btn-test-beep",
      "btn-dismiss-shed-notice",
      "relay-log-count",
      "telemetry-log-body",
      "btn-clear-log",
      "temp-ac",
      "toggle-ac-eco",
      "badge-ac-eco",
      "select-ac-temp",
      "slider-ac-watts",
      "input-ac-watts",
      "level-fridge",
      "select-fridge-level",
      "slider-fridge-watts",
      "input-fridge-watts",
      "mode-fryer",
      "select-fryer-preset",
      "slider-fryer-watts",
      "input-fryer-watts",
      "power-chart",
      "chart-legend-near",
      "chart-legend-threshold",
      "chart-sample-count",
      "next-sample-indicator",
      "config-voltage",
      "config-threshold",
      "config-overload-delay",
      "config-tariff",
      "config-tariff-slab",
      "mqtt-packet-counter",
      "mqtt-payload",
      "btn-copy-mqtt",
    ];
    ids.forEach((id) => {
      dom[id] = document.getElementById(id);
    });

    dom.appliances = {};
    Object.keys(APPLIANCE_SPECS).forEach((id) => {
      dom.appliances[id] = {
        card: document.getElementById(`card-${id}`),
        statusBadge: document.getElementById(`status-badge-${id}`),
        toggle: document.getElementById(`toggle-${id}`),
        badge: document.getElementById(`badge-${id}`),
        watts: document.getElementById(`watts-${id}`),
        meta: document.getElementById(`meta-${id}`),
        shareBadge: document.getElementById(`share-badge-${id}`),
        sharePctText: document.getElementById(`share-pct-text-${id}`),
        bar: document.getElementById(`bar-${id}`),
        priorityBadge: document.getElementById(`priority-badge-${id}`),
      };
    });

    dom.acPresetButtons = Array.from(document.querySelectorAll("[data-ac-temp]"));
    dom.fridgeLevelButtons = Array.from(document.querySelectorAll("[data-fridge-level]"));
    dom.fryerPresetButtons = Array.from(document.querySelectorAll("[data-fryer-preset]"));
    dom.delayPresetButtons = Array.from(document.querySelectorAll("[data-delay]"));
    dom.simModeRadios = Array.from(document.querySelectorAll('input[name="sim-mode"]'));
    dom.intervalRadios = Array.from(document.querySelectorAll('input[name="sampling-interval"]'));
  }

  function getZoneBadgeConfig(zone) {
    if (zone === "overload") {
      return { className: "status-badge badge-overload", text: "Overload (> Limit)" };
    }
    if (zone === "near") {
      return { className: "status-badge badge-near", text: "Near Threshold (>= 85%)" };
    }
    return { className: "status-badge badge-normal", text: "Normal (< 85%)" };
  }

  function renderTelemetryTable() {
    const tbody = dom["telemetry-log-body"];
    const count = state.eventLog.length;
    dom["relay-log-count"].textContent = `${count} event${count === 1 ? "" : "s"}`;
    tbody.innerHTML = "";

    if (count === 0) {
      const tr = document.createElement("tr");
      const td = document.createElement("td");
      td.colSpan = 6;
      td.className = "table-empty-cell";
      td.textContent = "No telemetry events recorded. Adjust loads past 85% / threshold or trigger Eco-Relay.";
      tr.appendChild(td);
      tbody.appendChild(tr);
      return;
    }

    state.eventLog.forEach((entry) => {
      const tr = document.createElement("tr");
      tr.className = `row-${entry.tone}`;

      const cells = [
        entry.time,
        `${formatNumber(entry.acW)} W`,
        `${formatNumber(entry.fridgeW)} W`,
        `${formatNumber(entry.fryerW)} W`,
        `${formatNumber(entry.totalW)} W`,
        entry.action,
      ];

      cells.forEach((val, idx) => {
        const td = document.createElement("td");
        if (idx === 4) {
          td.className = "total-strong";
        }
        td.textContent = val;
        tr.appendChild(td);
      });

      tbody.appendChild(tr);
    });
  }

  function updateCustomSelectOption(selectEl, activeWatts, isCustom) {
    if (!selectEl) return;
    const customOpt = selectEl.querySelector('option[value="custom"]');
    if (!customOpt) return;
    if (isCustom) {
      customOpt.hidden = false;
      customOpt.disabled = false;
      customOpt.textContent = `Custom (${formatNumber(activeWatts)} W)`;
    } else {
      customOpt.hidden = true;
      customOpt.disabled = true;
      customOpt.textContent = "Custom Wattage";
    }
  }

  function renderApplianceCards(metrics, skipInputOverwriteForId) {
    Object.keys(APPLIANCE_SPECS).forEach((id) => {
      const app = state.appliances[id];
      const els = dom.appliances[id];
      const activeWatts = app.enabled ? app.watts : 0;
      const appKw = activeWatts / 1000;
      const appAmps = metrics.voltage > 0 ? activeWatts / metrics.voltage : 0;
      const appHourlyCost = appKw * metrics.tariffRate;
      const sharePct = metrics.totalWatts > 0 ? (activeWatts / metrics.totalWatts) * 100 : 0;

      els.card.classList.remove("is-on", "is-off", "is-eco", "zone-normal", "zone-near", "zone-overload", "zone-off");
      els.card.classList.add(app.enabled ? "is-on" : "is-off");
      els.card.classList.add(app.enabled ? `zone-${metrics.healthZone}` : "zone-off");
      if (id === "ac" && app.enabled && app.ecoMode) {
        els.card.classList.add("is-eco");
      }

      if (!app.enabled) {
        els.statusBadge.className = "status-badge badge-off";
        els.statusBadge.textContent = "OFF";
      } else if (metrics.healthZone === "overload") {
        els.statusBadge.className = "status-badge badge-overload";
        els.statusBadge.textContent = "Overload";
      } else if (metrics.healthZone === "near") {
        els.statusBadge.className = "status-badge badge-near";
        els.statusBadge.textContent = "Near Threshold";
      } else {
        els.statusBadge.className = "status-badge badge-normal";
        els.statusBadge.textContent = "Normal";
      }

      els.toggle.checked = app.enabled;
      els.badge.textContent = app.enabled ? "ON" : "OFF";
      els.watts.textContent = `${formatNumber(activeWatts)} W`;
      els.meta.textContent = `${appKw.toFixed(2)} kW · ${appAmps.toFixed(2)} A · ${appHourlyCost.toFixed(2)} AED/hr`;
      els.shareBadge.textContent = `${sharePct.toFixed(1)}% of total`;
      els.sharePctText.textContent = `${sharePct.toFixed(1)}%`;
      els.bar.style.width = `${clamp(sharePct, 0, 100).toFixed(1)}%`;

      if (els.priorityBadge) {
        const isLastOpened = app.enabled && state.lastOpenedAppliance === id;
        els.priorityBadge.classList.toggle("hidden", !isLastOpened);
      }
    });

    // AC temperature selector, slider & watt input sync
    const ac = state.appliances.ac;
    const acActiveWatts = ac.enabled ? Math.round(ac.watts) : 0;
    const acTempDisplay = !ac.enabled
      ? "OFF"
      : ac.customWatts
        ? `~${ac.tempC}°C`
        : ac.ecoMode
          ? "24°C Eco"
          : `${ac.tempC}°C`;
    dom["temp-ac"].textContent = acTempDisplay;
    dom["toggle-ac-eco"].checked = ac.enabled && ac.ecoMode && acActiveWatts <= APPLIANCE_SPECS.ac.ecoCapWatts;
    dom["badge-ac-eco"].textContent =
      ac.enabled && ac.ecoMode && acActiveWatts <= APPLIANCE_SPECS.ac.ecoCapWatts
        ? "Eco 24°C (800 W)"
        : "Eco 24°C";

    updateCustomSelectOption(dom["select-ac-temp"], acActiveWatts, ac.enabled && ac.customWatts);
    dom["select-ac-temp"].value = !ac.enabled
      ? "off"
      : ac.customWatts
        ? "custom"
        : String(ac.tempC);
    dom["slider-ac-watts"].value = String(acActiveWatts);
    if (skipInputOverwriteForId !== "input-ac-watts") {
      dom["input-ac-watts"].value = String(acActiveWatts);
    }

    dom.acPresetButtons.forEach((btn) => {
      const btnTemp = Number(btn.dataset.acTemp);
      const active = ac.enabled && !ac.customWatts && ac.tempC === btnTemp;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    // Refrigerator cooling level selector, slider & watt input sync
    const fridge = state.appliances.fridge;
    const fridgeActiveWatts = fridge.enabled ? Math.round(fridge.watts) : 0;
    const fridgePreset =
      FRIDGE_LEVEL_PRESETS[fridge.level] || FRIDGE_LEVEL_PRESETS[APPLIANCE_SPECS.fridge.defaultLevel];
    dom["level-fridge"].textContent = !fridge.enabled
      ? "OFF (Standby)"
      : fridge.customWatts
        ? `Custom (${formatNumber(fridgeActiveWatts)} W) · ~Level ${fridge.level}`
        : fridgePreset.label;

    updateCustomSelectOption(
      dom["select-fridge-level"],
      fridgeActiveWatts,
      fridge.enabled && fridge.customWatts
    );
    dom["select-fridge-level"].value = !fridge.enabled
      ? "off"
      : fridge.customWatts
        ? "custom"
        : String(fridge.level);
    dom["slider-fridge-watts"].value = String(fridgeActiveWatts);
    if (skipInputOverwriteForId !== "input-fridge-watts") {
      dom["input-fridge-watts"].value = String(fridgeActiveWatts);
    }

    dom.fridgeLevelButtons.forEach((btn) => {
      const btnLevel = Number(btn.dataset.fridgeLevel);
      const active = fridge.enabled && !fridge.customWatts && fridge.level === btnLevel;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });

    // Air Fryer food preset selector, slider & watt input sync
    const fryer = state.appliances.fryer;
    const fryerActiveWatts = fryer.enabled ? Math.round(fryer.watts) : 0;
    const activePresetId = fryer.enabled ? fryer.presetId : "off";
    const fryerPreset = FRYER_FOOD_PRESETS[activePresetId] || FRYER_FOOD_PRESETS.off;
    dom["mode-fryer"].textContent = !fryer.enabled
      ? FRYER_FOOD_PRESETS.off.label
      : fryer.customWatts
        ? `Custom (${formatNumber(fryerActiveWatts)} W)`
        : fryerPreset.label;

    updateCustomSelectOption(
      dom["select-fryer-preset"],
      fryerActiveWatts,
      fryer.enabled && fryer.customWatts
    );
    dom["select-fryer-preset"].value = !fryer.enabled
      ? "off"
      : fryer.customWatts
        ? "custom"
        : activePresetId;
    dom["slider-fryer-watts"].value = String(fryerActiveWatts);
    if (skipInputOverwriteForId !== "input-fryer-watts") {
      dom["input-fryer-watts"].value = String(fryerActiveWatts);
    }

    dom.fryerPresetButtons.forEach((btn) => {
      const active =
        (!fryer.enabled && btn.dataset.fryerPreset === "off") ||
        (fryer.enabled && !fryer.customWatts && btn.dataset.fryerPreset === activePresetId);
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
  }

  function renderDashboard(metrics, skipInputOverwriteForId) {
    // 1. Header Simulation Pill
    const isAuto = state.config.simulationMode === "auto";
    dom["sim-mode-pill"].classList.toggle("mode-auto", isAuto);
    dom["sim-mode-pill"].classList.toggle("mode-manual", !isAuto);
    dom["sim-mode-pill-text"].textContent = isAuto
      ? `AUTO-SIM · ${state.config.samplingIntervalSec}s`
      : "MANUAL MODE";

    // 2. Live Power Gauge & Threshold Bar
    dom["kpi-total-watts"].textContent = `${formatNumber(metrics.totalWatts)} W`;
    dom["kpi-total-kw"].textContent = `${metrics.totalKw.toFixed(2)} kW`;
    dom["kpi-total-amps"].textContent = `${metrics.totalCurrentA.toFixed(2)} A @ ${metrics.voltage} V`;
    dom["kpi-load-percent"].textContent = `${metrics.loadRatio.toFixed(1)}% of limit`;
    dom["kpi-threshold-label"].textContent = `Limit: ${formatNumber(metrics.threshold)} W`;

    dom["gauge-card"].classList.remove("zone-normal", "zone-near", "zone-overload");
    dom["gauge-card"].classList.add(`zone-${metrics.healthZone}`);

    const zoneBadge = getZoneBadgeConfig(metrics.healthZone);
    dom["gauge-zone-badge"].className = zoneBadge.className;
    dom["gauge-zone-badge"].textContent = zoneBadge.text;

    GaugeRenderer.update(metrics);

    // 3. System Status, Overload Alert & Virtual Eco-Relay KPI Cards
    const isCountdown = state.overloadPhase === "countdown" && metrics.isOverload;
    const isAlarmActive = state.overloadPhase === "alarm" && metrics.isOverload;

    const statusCard = dom["kpi-status-card"];
    statusCard.classList.remove("status-normal", "status-near", "status-overload", "status-countdown");
    statusCard.classList.add(isCountdown ? "status-countdown" : `status-${metrics.healthZone}`);

    dom["kpi-status-pill"].className = zoneBadge.className;
    dom["kpi-status-pill"].textContent = isCountdown
      ? `Waiting (${state.overloadRemainingSec}s)`
      : isAlarmActive
        ? "Overload"
        : metrics.healthZone === "near"
          ? "Near Threshold"
          : "Normal";

    dom["kpi-system-status"].textContent = isAlarmActive
      ? "OVERLOAD ALERT"
      : isCountdown
        ? "OVERLOAD WARNING"
        : "NORMAL";
    dom["kpi-status-detail"].textContent = isAlarmActive
      ? `${formatNumber(metrics.totalWatts)} W > ${formatNumber(metrics.threshold)} W threshold` +
        (state.alarmMuted ? " (Muted)" : "")
      : isCountdown
        ? `Overload detected — waiting ${state.overloadRemainingSec}s before alarm & auto-eco...`
        : metrics.isNearThreshold
          ? `At ${metrics.loadRatio.toFixed(1)}% of limit (>= 85% warning)`
          : `${formatNumber(metrics.totalWatts)} W <= ${formatNumber(metrics.threshold)} W threshold`;

    dom["kpi-alert-card"].classList.remove("alert-off", "alert-pending", "alert-on");
    if (isAlarmActive) {
      dom["kpi-alert-card"].classList.add("alert-on");
      dom["kpi-alert-state"].textContent = "ON";
      dom["kpi-alert-detail"].textContent =
        `Exceeded ${formatNumber(metrics.threshold)} W for ${state.overloadTriggeredSec}s (+${formatNumber(metrics.totalWatts - metrics.threshold)} W)` +
        (state.alarmMuted ? " · Sound Muted" : " · Alarm Active");
    } else if (isCountdown) {
      dom["kpi-alert-card"].classList.add("alert-pending");
      dom["kpi-alert-state"].textContent = "OFF";
      dom["kpi-alert-detail"].textContent =
        `Waiting ${state.overloadRemainingSec}s before OVERLOAD ALERT = ON`;
    } else {
      dom["kpi-alert-card"].classList.add("alert-off");
      dom["kpi-alert-state"].textContent = "OFF";
      dom["kpi-alert-detail"].textContent = metrics.isNearThreshold
        ? "Approaching overload threshold"
        : "Load within safe operating limit";
    }

    const relayCard = dom["kpi-relay-card"];
    const relayPanel = dom["relay-panel"];
    relayCard.classList.remove("relay-standby", "relay-active");
    relayPanel.classList.remove("state-standby", "state-near", "state-countdown", "state-overload", "state-autoshed");

    if (isAlarmActive) {
      relayCard.classList.add("relay-active");
      relayPanel.classList.add("state-overload");
      dom["kpi-relay-state"].textContent = "ACTIVE";
      dom["kpi-relay-detail"].textContent = "Overload alert active";
      dom["relay-badge"].className = "status-pill pill-overload";
      dom["relay-badge"].textContent = "ECO-RELAY: OVERLOAD ALERT ACTIVE";
      dom["relay-message"].textContent =
        `OVERLOAD ALERT: Total load (${formatNumber(metrics.totalWatts)} W) exceeded ${formatNumber(metrics.threshold)} W for ` +
        `${state.overloadTriggeredSec}s! ` +
        (state.alarmMuted
          ? "Sound muted — visual alert remains active."
          : "Audio alarm active (1.2s pulse).");
    } else if (isCountdown) {
      relayCard.classList.add("relay-standby");
      relayPanel.classList.add("state-countdown");
      dom["kpi-relay-state"].textContent = "STANDBY";
      dom["kpi-relay-detail"].textContent = `Eco-Relay armed — waiting ${state.overloadRemainingSec}s`;
      dom["relay-badge"].className = "status-pill pill-countdown";
      dom["relay-badge"].textContent = `ECO-RELAY: ARMED (${state.overloadRemainingSec}s)`;
      dom["relay-message"].textContent =
        `Overload detected (${formatNumber(metrics.totalWatts)} W > ${formatNumber(metrics.threshold)} W) ` +
        `— waiting ${state.overloadRemainingSec}s before alarm & auto-eco...`;
    } else if (state.autoShedNotice) {
      relayCard.classList.add("relay-active");
      relayPanel.classList.add("state-autoshed");
      dom["kpi-relay-state"].textContent = "AUTO-SHED";
      dom["kpi-relay-detail"].textContent = "Load stabilized below threshold";
      dom["relay-badge"].className = "status-pill pill-autoshed";
      dom["relay-badge"].textContent = "ECO-RELAY: AUTO-ECO EXECUTED";
      dom["relay-message"].textContent =
        `${state.autoShedNotice.actions}. Load stabilized at ${formatNumber(state.autoShedNotice.resultingWatts)} W ` +
        `(<= ${formatNumber(state.autoShedNotice.threshold)} W limit).`;
    } else {
      relayCard.classList.add("relay-standby");
      relayPanel.classList.add(metrics.isNearThreshold ? "state-near" : "state-standby");
      dom["kpi-relay-state"].textContent = "STANDBY";
      dom["kpi-relay-detail"].textContent = metrics.isNearThreshold
        ? "Monitoring >= 85% load"
        : "No load-shedding required";
      dom["relay-badge"].className = "status-pill pill-standby";
      dom["relay-badge"].textContent = "ECO-RELAY: STANDBY";
      dom["relay-message"].textContent = metrics.isNearThreshold
        ? `Total consumption (${formatNumber(metrics.totalWatts)} W) is at ${metrics.loadRatio.toFixed(1)}% of the ${formatNumber(
            metrics.threshold
          )} W limit. Virtual Eco-Relay remains on STANDBY.`
        : `Total consumption (${formatNumber(metrics.totalWatts)} W) is within the ` +
          `${formatNumber(metrics.threshold)} W threshold. Virtual Eco-Relay remains on STANDBY.`;
    }

    dom["btn-dismiss-shed-notice"].classList.toggle("hidden", !state.autoShedNotice || metrics.isOverload);
    dom["auto-shed-toggle"].checked = state.config.autoLoadShedding;
    dom["btn-shed-fryer"].disabled = !state.appliances.fryer.enabled || metrics.fryerWatts === 0;
    dom["btn-shed-ac-eco"].disabled =
      !state.appliances.ac.enabled ||
      (state.appliances.ac.ecoMode &&
        state.appliances.ac.tempC === APPLIANCE_SPECS.ac.ecoTempC &&
        metrics.acWatts <= APPLIANCE_SPECS.ac.ecoCapWatts &&
        !state.appliances.ac.customWatts);

    // 3b. Estimated Energy Cost Card (AED/kWh, AED/hr, Monthly AED, Session kWh & AED)
    dom["kpi-cost-rate-badge"].textContent = `${metrics.tariffRate.toFixed(2)} AED/kWh`;
    dom["kpi-cost-hourly"].textContent = `${metrics.hourlyCostAed.toFixed(2)} AED/hr`;
    dom["kpi-cost-monthly"].textContent = `${metrics.monthlyCostAed.toLocaleString("en-US", {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    })} AED/mo`;
    dom["kpi-session-energy"].textContent = `${state.sessionKwh.toFixed(4)} kWh`;
    dom["kpi-session-cost"].textContent = `${state.sessionCostAed.toFixed(4)} AED`;

    // 4. Physical Appliance Cards
    renderApplianceCards(metrics, skipInputOverwriteForId);

    // 5. CLO7 Configuration Controls Sync
    dom.simModeRadios.forEach((r) => {
      r.checked = r.value === state.config.simulationMode;
    });
    dom.intervalRadios.forEach((r) => {
      r.checked = Number(r.value) === state.config.samplingIntervalSec;
    });
    if (skipInputOverwriteForId !== "config-voltage") {
      dom["config-voltage"].value = String(state.config.voltageRef);
    }
    if (skipInputOverwriteForId !== "config-threshold") {
      dom["config-threshold"].value = String(state.config.thresholdWatts);
    }
    if (skipInputOverwriteForId !== "config-overload-delay") {
      dom["config-overload-delay"].value = String(state.config.overloadDelaySec);
    }
    dom.delayPresetButtons.forEach((btn) => {
      const presetSec = Number(btn.dataset.delay);
      const active = presetSec === state.config.overloadDelaySec;
      btn.classList.toggle("is-active", active);
      btn.setAttribute("aria-pressed", active ? "true" : "false");
    });
    if (skipInputOverwriteForId !== "config-tariff") {
      dom["config-tariff"].value = metrics.tariffRate.toFixed(2);
    }
    dom["config-tariff-slab"].value = state.tariffSelection;

    // 6. Telemetry Chart
    dom["chart-legend-near"].textContent = `85% (${formatNumber(metrics.nearThresholdWatts)} W)`;
    dom["chart-legend-threshold"].textContent = `Limit (${formatNumber(metrics.threshold)} W)`;
    dom["chart-sample-count"].textContent = `${state.history.length} sample${
      state.history.length === 1 ? "" : "s"
    } plotted`;
    dom["next-sample-indicator"].textContent = isAuto
      ? `Sampling every ${state.config.samplingIntervalSec}s`
      : "Manual updates active";

    ChartRenderer.draw(dom["power-chart"], state.history, metrics.threshold, metrics.nearThresholdWatts);

    // 7. Timestamped IoT Telemetry & Action Log Table
    renderTelemetryTable();

    // 8. Live Simulated MQTT Payload (CLO4)
    state.packetCount += 1;
    dom["mqtt-packet-counter"].textContent = `Packet #${state.packetCount}`;
    const packet = TelemetryEngine.buildMqttPacket(metrics);
    dom["mqtt-payload"].textContent = JSON.stringify(packet, null, 2);

    // 9. Overload Countdown / Alarm Banner, Web Audio Beep & Flashing Tab Title
    syncOverloadAlarm(metrics);
  }

  function recordChartPoint(metrics) {
    state.history.push({
      totalWatts: metrics.totalWatts,
      label: formatTime(new Date()),
    });
    if (state.history.length > MAX_CHART_POINTS) {
      state.history.shift();
    }
  }

  function updateAll(pushHistoryPoint, skipInputOverwriteForId, accumulateSession) {
    const metrics = TelemetryEngine.evaluateControlRules();
    if (accumulateSession) {
      const deltaHours = state.config.samplingIntervalSec / 3600;
      const deltaKwh = metrics.totalKw * deltaHours;
      state.sessionKwh += deltaKwh;
      state.sessionCostAed += deltaKwh * metrics.tariffRate;
    }
    if (pushHistoryPoint) {
      recordChartPoint(metrics);
    }
    renderDashboard(metrics, skipInputOverwriteForId);
  }

  /* ========================================================================
     8. Physical Appliance Control Helpers & Event Handlers
     ======================================================================== */
  function findNearestPreset(presetsObj, watts, excludeKey) {
    const allEntries = Object.values(presetsObj);
    const entries =
      excludeKey !== undefined ? allEntries.filter((p) => p.id !== excludeKey) : allEntries;
    let exactMatch = null;
    let nearest = entries[0] || null;
    let bestDiff = Infinity;

    entries.forEach((p) => {
      if (p.watts === watts) {
        exactMatch = p;
      }
      const diff = Math.abs(p.watts - watts);
      if (diff < bestDiff) {
        bestDiff = diff;
        nearest = p;
      }
    });

    return { exactMatch, nearest };
  }

  function setAcTemperature(tempC) {
    const clampedTemp = Math.round(
      clamp(tempC, APPLIANCE_SPECS.ac.minTempC, APPLIANCE_SPECS.ac.maxTempC)
    );
    const preset = AC_TEMP_PRESETS[clampedTemp] || AC_TEMP_PRESETS[APPLIANCE_SPECS.ac.defaultTempC];
    const ac = state.appliances.ac;
    const wasEnabled = ac.enabled;

    if (!preset.eco && ac.tempC !== preset.tempC) {
      ac.preEcoTempC = preset.tempC;
    }
    ac.enabled = true;
    ac.tempC = preset.tempC;
    ac.lastActiveTempC = preset.tempC;
    ac.watts = preset.watts;
    ac.lastActiveWatts = preset.watts;
    ac.ecoMode = preset.eco;
    ac.customWatts = false;

    markAppliancePowerState("ac", wasEnabled, true);
    state.autoShedNotice = null;
    state.alarmLatchedNotice = null;
    updateAll(true);
  }

  function setAcWatts(rawWatts, skipInputOverwrite, pushChartPoint = true) {
    const watts = Math.round(
      clamp(rawWatts, APPLIANCE_SPECS.ac.minWatts, APPLIANCE_SPECS.ac.maxWatts)
    );
    const ac = state.appliances.ac;
    const wasEnabled = ac.enabled;

    if (watts === 0) {
      ac.lastActiveTempC = ac.tempC;
      if (ac.watts > 0) ac.lastActiveWatts = ac.watts;
      ac.enabled = false;
      ac.watts = 0;
      ac.ecoMode = false;
      ac.customWatts = false;
      markAppliancePowerState("ac", wasEnabled, false);
    } else {
      const { exactMatch, nearest } = findNearestPreset(AC_TEMP_PRESETS, watts);
      if (exactMatch) {
        if (!exactMatch.eco) ac.preEcoTempC = exactMatch.tempC;
        ac.tempC = exactMatch.tempC;
        ac.lastActiveTempC = exactMatch.tempC;
        ac.ecoMode = exactMatch.eco;
        ac.customWatts = false;
      } else {
        ac.tempC = nearest.tempC;
        ac.ecoMode = watts <= APPLIANCE_SPECS.ac.ecoCapWatts;
        ac.customWatts = true;
      }
      ac.enabled = true;
      ac.watts = watts;
      ac.lastActiveWatts = watts;
      markAppliancePowerState("ac", wasEnabled, true);
      state.autoShedNotice = null;
      state.alarmLatchedNotice = null;
    }

    updateAll(pushChartPoint, skipInputOverwrite ? "input-ac-watts" : null);
  }

  function setFridgeLevel(level) {
    const clampedLevel = Math.round(
      clamp(level, APPLIANCE_SPECS.fridge.minLevel, APPLIANCE_SPECS.fridge.maxLevel)
    );
    const preset =
      FRIDGE_LEVEL_PRESETS[clampedLevel] || FRIDGE_LEVEL_PRESETS[APPLIANCE_SPECS.fridge.defaultLevel];
    const fridge = state.appliances.fridge;
    const wasEnabled = fridge.enabled;

    fridge.enabled = true;
    fridge.level = preset.level;
    fridge.lastActiveLevel = preset.level;
    fridge.watts = preset.watts;
    fridge.lastActiveWatts = preset.watts;
    fridge.customWatts = false;

    markAppliancePowerState("fridge", wasEnabled, true);
    state.autoShedNotice = null;
    state.alarmLatchedNotice = null;
    updateAll(true);
  }

  function setFridgeWatts(rawWatts, skipInputOverwrite, pushChartPoint = true) {
    const watts = Math.round(
      clamp(rawWatts, APPLIANCE_SPECS.fridge.minWatts, APPLIANCE_SPECS.fridge.maxWatts)
    );
    const fridge = state.appliances.fridge;
    const wasEnabled = fridge.enabled;

    if (watts === 0) {
      fridge.lastActiveLevel = fridge.level;
      if (fridge.watts > 0) fridge.lastActiveWatts = fridge.watts;
      fridge.enabled = false;
      fridge.watts = 0;
      fridge.customWatts = false;
      markAppliancePowerState("fridge", wasEnabled, false);
    } else {
      const { exactMatch, nearest } = findNearestPreset(FRIDGE_LEVEL_PRESETS, watts);
      if (exactMatch) {
        fridge.level = exactMatch.level;
        fridge.lastActiveLevel = exactMatch.level;
        fridge.customWatts = false;
      } else {
        fridge.level = nearest.level;
        fridge.customWatts = true;
      }
      fridge.enabled = true;
      fridge.watts = watts;
      fridge.lastActiveWatts = watts;
      markAppliancePowerState("fridge", wasEnabled, true);
      state.autoShedNotice = null;
      state.alarmLatchedNotice = null;
    }

    updateAll(pushChartPoint, skipInputOverwrite ? "input-fridge-watts" : null);
  }

  function setAirFryerPreset(presetId) {
    const preset = FRYER_FOOD_PRESETS[presetId] || FRYER_FOOD_PRESETS.off;
    const fryer = state.appliances.fryer;
    const wasEnabled = fryer.enabled;

    if (preset.id === "off") {
      if (fryer.presetId && fryer.presetId !== "off" && fryer.presetId !== "custom") {
        fryer.lastActivePresetId = fryer.presetId;
      }
      if (fryer.watts > 0) {
        fryer.lastActiveWatts = fryer.watts;
      }
      fryer.enabled = false;
      fryer.presetId = "off";
      fryer.watts = 0;
      fryer.customWatts = false;
      markAppliancePowerState("fryer", wasEnabled, false);
    } else {
      fryer.enabled = true;
      fryer.presetId = preset.id;
      fryer.lastActivePresetId = preset.id;
      fryer.watts = preset.watts;
      fryer.lastActiveWatts = preset.watts;
      fryer.customWatts = false;
      markAppliancePowerState("fryer", wasEnabled, true);
      state.autoShedNotice = null;
      state.alarmLatchedNotice = null;
    }

    updateAll(true);
  }

  function setAirFryerWatts(rawWatts, skipInputOverwrite, pushChartPoint = true) {
    const watts = Math.round(
      clamp(rawWatts, APPLIANCE_SPECS.fryer.minWatts, APPLIANCE_SPECS.fryer.maxWatts)
    );
    const fryer = state.appliances.fryer;
    const wasEnabled = fryer.enabled;

    if (watts === 0) {
      if (fryer.presetId && fryer.presetId !== "off" && fryer.presetId !== "custom") {
        fryer.lastActivePresetId = fryer.presetId;
      }
      if (fryer.watts > 0) fryer.lastActiveWatts = fryer.watts;
      fryer.enabled = false;
      fryer.presetId = "off";
      fryer.watts = 0;
      fryer.customWatts = false;
      markAppliancePowerState("fryer", wasEnabled, false);
    } else {
      const { exactMatch } = findNearestPreset(FRYER_FOOD_PRESETS, watts, "off");
      if (exactMatch) {
        fryer.presetId = exactMatch.id;
        fryer.lastActivePresetId = exactMatch.id;
        fryer.customWatts = false;
      } else {
        fryer.presetId = "custom";
        fryer.customWatts = true;
      }
      fryer.enabled = true;
      fryer.watts = watts;
      fryer.lastActiveWatts = watts;
      markAppliancePowerState("fryer", wasEnabled, true);
      state.autoShedNotice = null;
      state.alarmLatchedNotice = null;
    }

    updateAll(pushChartPoint, skipInputOverwrite ? "input-fryer-watts" : null);
  }

  function setOverloadDelaySec(delaySec, skipInputOverwrite) {
    const clamped = Math.round(clamp(delaySec, OVERLOAD_DELAY_MIN, OVERLOAD_DELAY_MAX));
    state.config.overloadDelaySec = clamped;
    updateAll(false, skipInputOverwrite ? "config-overload-delay" : null);
  }

  function setSimulationMode(mode) {
    state.config.simulationMode = mode;
    if (mode === "auto") {
      SensorSimulator.startAutoLoop();
    } else {
      SensorSimulator.stopAutoLoop();
      // Snap back to exact nominal preset (or custom base) wattages when returning to Manual mode
      const ac = state.appliances.ac;
      const fridge = state.appliances.fridge;
      const fryer = state.appliances.fryer;
      if (ac.enabled) {
        ac.watts = ac.customWatts
          ? ac.lastActiveWatts
          : (AC_TEMP_PRESETS[ac.tempC] || AC_TEMP_PRESETS[APPLIANCE_SPECS.ac.defaultTempC]).watts;
      }
      if (fridge.enabled) {
        fridge.watts = fridge.customWatts
          ? fridge.lastActiveWatts
          : (FRIDGE_LEVEL_PRESETS[fridge.level] || FRIDGE_LEVEL_PRESETS[APPLIANCE_SPECS.fridge.defaultLevel]).watts;
      }
      if (fryer.enabled) {
        fryer.watts = fryer.customWatts
          ? fryer.lastActiveWatts
          : (FRYER_FOOD_PRESETS[fryer.presetId] || FRYER_FOOD_PRESETS.chicken).watts;
      }
    }
    updateAll(false);
  }

  function resetToDefaults() {
    OverloadTimer.stop();
    AlarmAudio.stop(true);
    TabTitleAlert.stop();
    SensorSimulator.stopAutoLoop();

    state.appliances.ac = {
      enabled: true,
      tempC: APPLIANCE_SPECS.ac.defaultTempC,
      lastActiveTempC: APPLIANCE_SPECS.ac.defaultTempC,
      watts: AC_TEMP_PRESETS[APPLIANCE_SPECS.ac.defaultTempC].watts,
      lastActiveWatts: AC_TEMP_PRESETS[APPLIANCE_SPECS.ac.defaultTempC].watts,
      ecoMode: false,
      customWatts: false,
      preEcoTempC: APPLIANCE_SPECS.ac.defaultTempC,
    };
    state.appliances.fridge = {
      enabled: true,
      level: APPLIANCE_SPECS.fridge.defaultLevel,
      lastActiveLevel: APPLIANCE_SPECS.fridge.defaultLevel,
      watts: FRIDGE_LEVEL_PRESETS[APPLIANCE_SPECS.fridge.defaultLevel].watts,
      lastActiveWatts: FRIDGE_LEVEL_PRESETS[APPLIANCE_SPECS.fridge.defaultLevel].watts,
      customWatts: false,
    };
    state.appliances.fryer = {
      enabled: false,
      presetId: APPLIANCE_SPECS.fryer.defaultPresetId,
      lastActivePresetId: APPLIANCE_SPECS.fryer.defaultOnPresetId,
      watts: 0,
      lastActiveWatts: FRYER_FOOD_PRESETS[APPLIANCE_SPECS.fryer.defaultOnPresetId].watts,
      customWatts: false,
    };
    state.openOrder = ["ac", "fridge"];
    state.lastOpenedAppliance = "fridge";
    state.config = { ...DEFAULT_CONFIG };
    state.tariffSelection = "0.29";
    state.sessionKwh = 0;
    state.sessionCostAed = 0;
    state.overloadPhase = "idle";
    state.overloadElapsedSec = 0;
    state.overloadRemainingSec = 0;
    state.overloadTriggeredSec = DEFAULT_CONFIG.overloadDelaySec;
    state.autoShedNotice = null;
    state.alarmLatchedNotice = null;
    state.alarmDismissed = false;
    state.alarmMuted = false;
    state.lastZone = null;
    hideValidationNotice();

    const baseline = TelemetryEngine.computeMetrics();
    appendTelemetryLog(
      baseline,
      "Reset to Defaults (AC 22°C, Fridge Level 3, Fryer OFF, 5s delay, 0.29 AED/kWh)",
      "normal"
    );
    updateAll(true);
  }

  function bindEvents() {
    const unlockOnGesture = () => {
      AlarmAudio.unlock();
    };
    ["pointerdown", "keydown", "click", "touchstart"].forEach((evtName) => {
      document.addEventListener(evtName, unlockOnGesture, { capture: true, passive: true });
    });

    const toggleMute = () => {
      AlarmAudio.unlock();
      state.alarmMuted = !state.alarmMuted;
      if (state.alarmMuted) {
        AlarmAudio.stop(true);
      }

      const metrics = TelemetryEngine.computeMetrics();
      const isOverloadActive = state.overloadPhase === "alarm" || metrics.isOverload;
      const isCountdown = state.overloadPhase === "countdown" && metrics.isOverload;

      const logAction = state.alarmMuted
        ? isCountdown
          ? "Alarm Muted by User (Overload Countdown Active)"
          : isOverloadActive
            ? "Alarm Muted by User (Overload Active)"
            : "Alarm Muted by User (Standby)"
        : isOverloadActive
          ? "Alarm Unmuted by User (Overload Active)"
          : "Alarm Unmuted by User";

      appendTelemetryLog(
        metrics,
        logAction,
        isOverloadActive ? "alert" : isCountdown ? "near" : "normal"
      );
      renderDashboard(metrics);
    };

    // Top Overload Banner Actions
    dom["btn-alarm-shed-fryer"].addEventListener("click", () => {
      if (TelemetryEngine.shedAirFryer("Alarm Banner")) {
        state.autoShedNotice = null;
        state.alarmLatchedNotice = null;
        updateAll(true);
      }
    });

    dom["btn-alarm-shed-ac-eco"].addEventListener("click", () => {
      if (TelemetryEngine.enableAcEcoMode("Alarm Banner")) {
        state.autoShedNotice = null;
        state.alarmLatchedNotice = null;
        updateAll(true);
      }
    });

    dom["btn-alarm-mute"].addEventListener("click", toggleMute);
    dom["btn-relay-mute-alarm"].addEventListener("click", toggleMute);
    dom["btn-header-mute-alarm"].addEventListener("click", toggleMute);

    dom["btn-test-beep"].addEventListener("click", () => {
      AlarmAudio.playSingleAlertBeep();
    });

    dom["btn-alarm-dismiss"].addEventListener("click", () => {
      state.alarmDismissed = true;
      state.alarmLatchedNotice = null;
      AlarmAudio.stop(true);
      const metrics = TelemetryEngine.computeMetrics();
      syncOverloadAlarm(metrics);
    });

    dom["btn-dismiss-validation"].addEventListener("click", hideValidationNotice);

    // Helper for throttling chart points during rapid range slider drags
    let lastSliderChartPushMs = 0;
    const shouldPushSliderChartPoint = () => {
      const now = Date.now();
      if (now - lastSliderChartPushMs >= 250) {
        lastSliderChartPushMs = now;
        return true;
      }
      return false;
    };

    const bindWattNumericInput = (inputEl, maxWatts, fallbackFn, label, applyFn) => {
      const commit = () => {
        const check = sanitizeNumericInput(
          inputEl.value,
          0,
          maxWatts,
          fallbackFn(),
          label,
          0,
          Boolean(inputEl.validity && inputEl.validity.badInput)
        );
        if (check.adjusted) {
          showValidationNotice(check.notice);
        } else {
          hideValidationNotice();
        }
        applyFn(check.value, false, true);
      };

      inputEl.addEventListener("input", () => {
        const raw = inputEl.value.trim();
        if (raw === "") return;
        const val = Number(raw);
        if (!Number.isFinite(val) || val < 0 || val > maxWatts) {
          commit();
          return;
        }
        hideValidationNotice();
        applyFn(Math.round(val), true, shouldPushSliderChartPoint());
      });
      inputEl.addEventListener("change", commit);
      inputEl.addEventListener("blur", commit);
      inputEl.addEventListener("keydown", (e) => {
        if (e.key === "Enter") commit();
      });
    };

    // 1. Air Conditioner Controls (Power Switch, Temp Select, Temp Presets, Eco Chip, Watt Slider & Input)
    dom.appliances.ac.toggle.addEventListener("change", () => {
      const ac = state.appliances.ac;
      if (dom.appliances.ac.toggle.checked) {
        if (ac.lastActiveWatts > 0 && ac.customWatts) {
          setAcWatts(ac.lastActiveWatts, false, true);
        } else {
          const targetTemp = clamp(
            ac.lastActiveTempC || APPLIANCE_SPECS.ac.defaultTempC,
            APPLIANCE_SPECS.ac.minTempC,
            APPLIANCE_SPECS.ac.maxTempC
          );
          setAcTemperature(targetTemp);
        }
      } else {
        TelemetryEngine.shedApplianceOff("ac", "User Toggle", true);
        updateAll(true);
      }
    });

    dom["select-ac-temp"].addEventListener("change", () => {
      const selected = dom["select-ac-temp"].value;
      if (selected !== "custom" && selected !== "off") {
        setAcTemperature(Number(selected));
      }
    });

    dom.acPresetButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        setAcTemperature(Number(btn.dataset.acTemp));
      });
    });

    dom["slider-ac-watts"].addEventListener("input", () => {
      hideValidationNotice();
      setAcWatts(Number(dom["slider-ac-watts"].value), false, shouldPushSliderChartPoint());
    });
    dom["slider-ac-watts"].addEventListener("change", () => {
      const val = Number(dom["slider-ac-watts"].value);
      const lastPt = state.history[state.history.length - 1];
      const current = TelemetryEngine.computeMetrics();
      if (!lastPt || Math.round(lastPt.totalWatts) !== Math.round(current.totalWatts)) {
        setAcWatts(val, false, true);
      }
    });

    bindWattNumericInput(
      dom["input-ac-watts"],
      APPLIANCE_SPECS.ac.maxWatts,
      () => (state.appliances.ac.enabled ? state.appliances.ac.watts : 0),
      "Air Conditioner (W)",
      setAcWatts
    );

    dom["toggle-ac-eco"].addEventListener("change", () => {
      const ac = state.appliances.ac;
      const wasEnabled = ac.enabled;
      if (dom["toggle-ac-eco"].checked) {
        if (ac.enabled && ac.tempC < APPLIANCE_SPECS.ac.ecoTempC) {
          ac.preEcoTempC = ac.tempC;
        }
        const ecoTemp = APPLIANCE_SPECS.ac.ecoTempC;
        const ecoWatts = AC_TEMP_PRESETS[ecoTemp].watts;
        ac.enabled = true;
        ac.tempC = ecoTemp;
        ac.lastActiveTempC = ecoTemp;
        ac.watts = ecoWatts;
        ac.lastActiveWatts = ecoWatts;
        ac.ecoMode = true;
        ac.customWatts = false;
        markAppliancePowerState("ac", wasEnabled, true);
        state.autoShedNotice = null;
        state.alarmLatchedNotice = null;
        appendTelemetryLog(
          TelemetryEngine.computeMetrics(),
          "AC switched to 24°C Eco Mode (800 W)",
          "shed"
        );
        updateAll(true);
      } else {
        const restoreTemp =
          ac.preEcoTempC && ac.preEcoTempC < APPLIANCE_SPECS.ac.ecoTempC
            ? ac.preEcoTempC
            : APPLIANCE_SPECS.ac.defaultTempC;
        setAcTemperature(restoreTemp);
      }
    });

    // 2. Refrigerator Controls (Power Switch, Cooling Level Select, Level 1–5 Buttons, Watt Slider & Input)
    dom.appliances.fridge.toggle.addEventListener("change", () => {
      const fridge = state.appliances.fridge;
      if (dom.appliances.fridge.toggle.checked) {
        if (fridge.lastActiveWatts > 0 && fridge.customWatts) {
          setFridgeWatts(fridge.lastActiveWatts, false, true);
        } else {
          const targetLevel = clamp(
            fridge.lastActiveLevel || APPLIANCE_SPECS.fridge.defaultLevel,
            APPLIANCE_SPECS.fridge.minLevel,
            APPLIANCE_SPECS.fridge.maxLevel
          );
          setFridgeLevel(targetLevel);
        }
      } else {
        TelemetryEngine.shedApplianceOff("fridge", "User Toggle", true);
        updateAll(true);
      }
    });

    dom["select-fridge-level"].addEventListener("change", () => {
      const selected = dom["select-fridge-level"].value;
      if (selected !== "custom" && selected !== "off") {
        setFridgeLevel(Number(selected));
      }
    });

    dom.fridgeLevelButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        setFridgeLevel(Number(btn.dataset.fridgeLevel));
      });
    });

    dom["slider-fridge-watts"].addEventListener("input", () => {
      hideValidationNotice();
      setFridgeWatts(Number(dom["slider-fridge-watts"].value), false, shouldPushSliderChartPoint());
    });
    dom["slider-fridge-watts"].addEventListener("change", () => {
      const val = Number(dom["slider-fridge-watts"].value);
      const lastPt = state.history[state.history.length - 1];
      const current = TelemetryEngine.computeMetrics();
      if (!lastPt || Math.round(lastPt.totalWatts) !== Math.round(current.totalWatts)) {
        setFridgeWatts(val, false, true);
      }
    });

    bindWattNumericInput(
      dom["input-fridge-watts"],
      APPLIANCE_SPECS.fridge.maxWatts,
      () => (state.appliances.fridge.enabled ? state.appliances.fridge.watts : 0),
      "Refrigerator (W)",
      setFridgeWatts
    );

    // 3. Air Fryer Controls (Power Switch, Food Cooking Presets Select & Buttons, Watt Slider & Input)
    dom.appliances.fryer.toggle.addEventListener("change", () => {
      const fryer = state.appliances.fryer;
      if (dom.appliances.fryer.toggle.checked) {
        if (fryer.lastActiveWatts > 0 && fryer.customWatts) {
          setAirFryerWatts(fryer.lastActiveWatts, false, true);
        } else {
          const targetPreset =
            fryer.lastActivePresetId &&
            fryer.lastActivePresetId !== "off" &&
            FRYER_FOOD_PRESETS[fryer.lastActivePresetId]
              ? fryer.lastActivePresetId
              : APPLIANCE_SPECS.fryer.defaultOnPresetId;
          setAirFryerPreset(targetPreset);
        }
      } else {
        setAirFryerPreset("off");
      }
    });

    dom["select-fryer-preset"].addEventListener("change", () => {
      const selected = dom["select-fryer-preset"].value;
      if (selected !== "custom") {
        setAirFryerPreset(selected);
      }
    });

    dom.fryerPresetButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        setAirFryerPreset(btn.dataset.fryerPreset);
      });
    });

    dom["slider-fryer-watts"].addEventListener("input", () => {
      hideValidationNotice();
      setAirFryerWatts(Number(dom["slider-fryer-watts"].value), false, shouldPushSliderChartPoint());
    });
    dom["slider-fryer-watts"].addEventListener("change", () => {
      const val = Number(dom["slider-fryer-watts"].value);
      const lastPt = state.history[state.history.length - 1];
      const current = TelemetryEngine.computeMetrics();
      if (!lastPt || Math.round(lastPt.totalWatts) !== Math.round(current.totalWatts)) {
        setAirFryerWatts(val, false, true);
      }
    });

    bindWattNumericInput(
      dom["input-fryer-watts"],
      APPLIANCE_SPECS.fryer.maxWatts,
      () => (state.appliances.fryer.enabled ? state.appliances.fryer.watts : 0),
      "Air Fryer (W)",
      setAirFryerWatts
    );

    // Load-Shedding & Protection Control Banner Actions
    dom["auto-shed-toggle"].addEventListener("change", () => {
      state.config.autoLoadShedding = dom["auto-shed-toggle"].checked;
      appendTelemetryLog(
        TelemetryEngine.computeMetrics(),
        `Auto Load-Shedding switched ${state.config.autoLoadShedding ? "ON" : "OFF"}`,
        "normal"
      );
      if (!state.config.autoLoadShedding) {
        state.autoShedNotice = null;
      }
      updateAll(true);
    });

    dom["btn-shed-fryer"].addEventListener("click", () => {
      if (TelemetryEngine.shedAirFryer("Manual Trigger")) {
        state.autoShedNotice = null;
        state.alarmLatchedNotice = null;
        updateAll(true);
      }
    });

    dom["btn-shed-ac-eco"].addEventListener("click", () => {
      if (TelemetryEngine.enableAcEcoMode("Manual Trigger")) {
        state.autoShedNotice = null;
        state.alarmLatchedNotice = null;
        updateAll(true);
      }
    });

    dom["btn-dismiss-shed-notice"].addEventListener("click", () => {
      state.autoShedNotice = null;
      updateAll(false);
    });

    dom["btn-clear-log"].addEventListener("click", () => {
      state.eventLog = [];
      updateAll(false);
    });

    // Header Simulation Mode, Demo Overload & Reset Controls
    dom["sim-mode-pill"].addEventListener("click", () => {
      const next = state.config.simulationMode === "auto" ? "manual" : "auto";
      setSimulationMode(next);
    });

    dom["btn-preset-overload"].addEventListener("click", () => {
      AlarmAudio.unlock();
      OverloadTimer.stop();
      state.overloadPhase = "idle";
      state.overloadElapsedSec = 0;
      state.overloadRemainingSec = 0;
      state.autoShedNotice = null;
      state.alarmLatchedNotice = null;
      state.alarmDismissed = false;

      const useMaxDemo = state.config.thresholdWatts >= 3280;
      if (state.config.thresholdWatts >= 4460) {
        state.config.thresholdWatts = DEFAULT_CONFIG.thresholdWatts;
      }

      const demoTemp = useMaxDemo && state.config.thresholdWatts >= 3280 ? 20 : 22;
      const demoLevel = useMaxDemo && state.config.thresholdWatts >= 3280 ? 5 : 3;
      const demoPreset = useMaxDemo && state.config.thresholdWatts >= 3280 ? "steak" : "chicken";

      // AC -> 22°C Default (1,400 W), or 20°C (2,300 W) if threshold >= 3,280 W
      state.appliances.ac.enabled = true;
      state.appliances.ac.ecoMode = false;
      state.appliances.ac.customWatts = false;
      state.appliances.ac.tempC = demoTemp;
      state.appliances.ac.lastActiveTempC = demoTemp;
      state.appliances.ac.preEcoTempC = demoTemp;
      state.appliances.ac.watts = AC_TEMP_PRESETS[demoTemp].watts;
      state.appliances.ac.lastActiveWatts = AC_TEMP_PRESETS[demoTemp].watts;

      // Refrigerator -> Level 3 Default (180 W), or Level 5 (360 W) if threshold >= 3,280 W
      state.appliances.fridge.enabled = true;
      state.appliances.fridge.customWatts = false;
      state.appliances.fridge.level = demoLevel;
      state.appliances.fridge.lastActiveLevel = demoLevel;
      state.appliances.fridge.watts = FRIDGE_LEVEL_PRESETS[demoLevel].watts;
      state.appliances.fridge.lastActiveWatts = FRIDGE_LEVEL_PRESETS[demoLevel].watts;

      // Air Fryer -> Chicken (1,700 W) as last-opened appliance => 3,280 W total (or Steak 1,800 W => 4,460 W)
      state.appliances.fryer.enabled = true;
      state.appliances.fryer.customWatts = false;
      state.appliances.fryer.presetId = demoPreset;
      state.appliances.fryer.lastActivePresetId = demoPreset;
      state.appliances.fryer.watts = FRYER_FOOD_PRESETS[demoPreset].watts;
      state.appliances.fryer.lastActiveWatts = FRYER_FOOD_PRESETS[demoPreset].watts;

      state.openOrder = ["ac", "fridge", "fryer"];
      state.lastOpenedAppliance = "fryer";

      updateAll(true);
    });

    dom["btn-reset-defaults"].addEventListener("click", resetToDefaults);

    // CLO7 Sensor Configuration Handlers
    dom.simModeRadios.forEach((radio) => {
      radio.addEventListener("change", () => {
        if (radio.checked) {
          setSimulationMode(radio.value);
        }
      });
    });

    dom.intervalRadios.forEach((radio) => {
      radio.addEventListener("change", () => {
        if (radio.checked) {
          state.config.samplingIntervalSec = Number(radio.value);
          if (state.config.simulationMode === "auto") {
            SensorSimulator.startAutoLoop();
          }
          updateAll(false);
        }
      });
    });

    const commitVoltageInput = () => {
      const check = sanitizeNumericInput(
        dom["config-voltage"].value,
        100,
        260,
        DEFAULT_CONFIG.voltageRef,
        "Line Voltage Reference",
        0,
        Boolean(dom["config-voltage"].validity && dom["config-voltage"].validity.badInput)
      );
      if (check.adjusted) {
        showValidationNotice(check.notice);
      }
      state.config.voltageRef = check.value;
      updateAll(false);
    };

    dom["config-voltage"].addEventListener("input", () => {
      const raw = dom["config-voltage"].value.trim();
      if (raw === "") return;
      const val = Number(raw);
      if (!Number.isFinite(val) || val < 0 || val > 260) {
        commitVoltageInput();
      }
    });
    dom["config-voltage"].addEventListener("change", commitVoltageInput);
    dom["config-voltage"].addEventListener("blur", commitVoltageInput);
    dom["config-voltage"].addEventListener("keydown", (e) => {
      if (e.key === "Enter") commitVoltageInput();
    });

    const commitThresholdInput = () => {
      const check = sanitizeNumericInput(
        dom["config-threshold"].value,
        200,
        10000,
        DEFAULT_CONFIG.thresholdWatts,
        "Overload Threshold",
        0,
        Boolean(dom["config-threshold"].validity && dom["config-threshold"].validity.badInput)
      );
      if (check.adjusted) {
        showValidationNotice(check.notice);
      }
      state.config.thresholdWatts = check.value;
      updateAll(false);
    };

    dom["config-threshold"].addEventListener("input", () => {
      const raw = dom["config-threshold"].value.trim();
      if (raw === "") return;
      const val = Number(raw);
      if (!Number.isFinite(val) || val < 0 || val > 10000) {
        commitThresholdInput();
      }
    });
    dom["config-threshold"].addEventListener("change", commitThresholdInput);
    dom["config-threshold"].addEventListener("blur", commitThresholdInput);
    dom["config-threshold"].addEventListener("keydown", (e) => {
      if (e.key === "Enter") commitThresholdInput();
    });

    // Overload Alarm Delay (sec) — quick presets + live editable numeric input (1..60s)
    let delayDebounceId = null;

    const clearDelayDebounce = () => {
      if (delayDebounceId !== null) {
        window.clearTimeout(delayDebounceId);
        delayDebounceId = null;
      }
    };

    dom.delayPresetButtons.forEach((btn) => {
      btn.addEventListener("click", () => {
        clearDelayDebounce();
        hideValidationNotice();
        setOverloadDelaySec(Number(btn.dataset.delay), false);
      });
    });

    const commitDelayInput = () => {
      clearDelayDebounce();
      const check = sanitizeNumericInput(
        dom["config-overload-delay"].value,
        OVERLOAD_DELAY_MIN,
        OVERLOAD_DELAY_MAX,
        DEFAULT_CONFIG.overloadDelaySec,
        "Overload & Auto-Eco Delay Timer (s)",
        0,
        Boolean(dom["config-overload-delay"].validity && dom["config-overload-delay"].validity.badInput)
      );
      if (check.adjusted) {
        showValidationNotice(check.notice);
      }
      setOverloadDelaySec(check.value, false);
    };

    dom["config-overload-delay"].addEventListener("input", () => {
      clearDelayDebounce();
      const raw = dom["config-overload-delay"].value.trim();
      if (raw === "") return;
      const val = Number(raw);
      if (!Number.isFinite(val) || val < 0 || val > OVERLOAD_DELAY_MAX) {
        commitDelayInput();
        return;
      }
      if (val >= OVERLOAD_DELAY_MIN) {
        hideValidationNotice();
        delayDebounceId = window.setTimeout(() => {
          delayDebounceId = null;
          setOverloadDelaySec(Math.round(val), true);
        }, 350);
      }
    });
    dom["config-overload-delay"].addEventListener("change", commitDelayInput);
    dom["config-overload-delay"].addEventListener("blur", commitDelayInput);
    dom["config-overload-delay"].addEventListener("keydown", (e) => {
      if (e.key === "Enter") commitDelayInput();
    });

    // Electricity Tariff (AED/kWh) & DEWA Slab Selector
    const applyTariffValue = (rate, skipInputOverwrite) => {
      state.config.tariffRate = rate;
      const formatted = rate.toFixed(2);
      state.tariffSelection = DEWA_SLAB_VALUES.includes(formatted) ? formatted : "custom";
      updateAll(false, skipInputOverwrite ? "config-tariff" : null);
    };

    const commitTariffInput = () => {
      const check = sanitizeNumericInput(
        dom["config-tariff"].value,
        TARIFF_MIN,
        TARIFF_MAX,
        DEFAULT_CONFIG.tariffRate,
        "Electricity Tariff (AED/kWh)",
        2,
        Boolean(dom["config-tariff"].validity && dom["config-tariff"].validity.badInput)
      );
      if (check.adjusted) {
        showValidationNotice(check.notice);
      }
      applyTariffValue(check.value, false);
    };

    dom["config-tariff"].addEventListener("input", () => {
      const raw = dom["config-tariff"].value.trim();
      if (raw === "") return;
      const val = Number(raw);
      if (!Number.isFinite(val) || val < 0 || val > TARIFF_MAX) {
        commitTariffInput();
        return;
      }
      if (val >= TARIFF_MIN) {
        hideValidationNotice();
        const rounded = Math.round(val * 100) / 100;
        applyTariffValue(rounded, true);
      }
    });
    dom["config-tariff"].addEventListener("change", commitTariffInput);
    dom["config-tariff"].addEventListener("blur", commitTariffInput);
    dom["config-tariff"].addEventListener("keydown", (e) => {
      if (e.key === "Enter") commitTariffInput();
    });

    dom["config-tariff-slab"].addEventListener("change", () => {
      const selected = dom["config-tariff-slab"].value;
      if (selected === "custom") {
        state.tariffSelection = "custom";
        dom["config-tariff"].focus();
        dom["config-tariff"].select();
        updateAll(false);
        return;
      }
      const parsed = Number(selected);
      if (Number.isFinite(parsed)) {
        hideValidationNotice();
        state.tariffSelection = selected;
        state.config.tariffRate = parsed;
        updateAll(false);
      }
    });

    dom["btn-copy-mqtt"].addEventListener("click", () => {
      const text = dom["mqtt-payload"].textContent;
      const showCopied = () => {
        dom["btn-copy-mqtt"].textContent = "Copied!";
        window.setTimeout(() => {
          dom["btn-copy-mqtt"].textContent = "Copy JSON";
        }, 1400);
      };

      if (navigator.clipboard && navigator.clipboard.writeText) {
        navigator.clipboard.writeText(text).then(showCopied).catch(() => {
          fallbackCopyText(text);
          showCopied();
        });
      } else {
        fallbackCopyText(text);
        showCopied();
      }
    });

    function fallbackCopyText(text) {
      const temp = document.createElement("textarea");
      temp.value = text;
      temp.setAttribute("readonly", "");
      temp.style.position = "fixed";
      temp.style.opacity = "0";
      document.body.appendChild(temp);
      temp.select();
      try {
        document.execCommand("copy");
      } finally {
        document.body.removeChild(temp);
      }
    }

    window.addEventListener("resize", () => {
      const metrics = TelemetryEngine.computeMetrics();
      ChartRenderer.draw(
        dom["power-chart"],
        state.history,
        metrics.threshold,
        metrics.nearThresholdWatts
      );
      if (dom["overload-alarm-banner"] && dom["overload-alarm-banner"].classList.contains("is-visible")) {
        syncAlarmBannerOffset(true);
      }
    });
  }

  /* ========================================================================
     9. Application Bootstrap
     ======================================================================== */
  function init() {
    cacheDom();
    TabTitleAlert.captureOriginalTitle();
    GaugeRenderer.initStaticTracks();
    bindEvents();
    const initialMetrics = TelemetryEngine.computeMetrics();
    appendTelemetryLog(
      initialMetrics,
      "Simulation Initialized (NORMAL · AC 22°C, Fridge Level 3, Air Fryer OFF)",
      "normal"
    );
    updateAll(true);
  }

  document.addEventListener("DOMContentLoaded", init);
})();
