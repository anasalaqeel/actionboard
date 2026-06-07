import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
import { enable, disable, isEnabled } from "@tauri-apps/plugin-autostart";
import "./App.css";
interface ButtonConfig {
  id: number;
  label: string;
  icon: string;
  color: string;
  actionType: "program" | "sound" | "link" | "none";
  value: string;
  args: string[];
  volume?: number;
  hotkeyCodes?: number[];
  hotkeyName?: string;
}

interface ActivePlayback {
  audioElements: HTMLAudioElement[];
  audioContexts: AudioContext[];
  bufferSources: AudioBufferSourceNode[];
}

const activePlayback: ActivePlayback = {
  audioElements: [],
  audioContexts: [],
  bufferSources: []
};

const getFriendlyKeyName = (key: string) => {
  if (key === " ") return "Spacebar";
  if (key === "Control") return "Ctrl";
  if (key === "Escape") return "Esc";
  if (key === "ArrowUp") return "Up Arrow";
  if (key === "ArrowDown") return "Down Arrow";
  if (key === "ArrowLeft") return "Left Arrow";
  if (key === "ArrowRight") return "Right Arrow";
  return key.charAt(0).toUpperCase() + key.slice(1);
};

const stopAllSounds = async () => {
  try { await invoke("stop_all_sounds_rs"); } catch {}
  activePlayback.audioElements.forEach(a => { try { a.pause(); a.currentTime = 0; } catch {} });
  activePlayback.audioElements = [];
  activePlayback.bufferSources.forEach(s => { try { s.stop(); } catch {} });
  activePlayback.bufferSources = [];
  activePlayback.audioContexts.forEach(c => { try { if (c.state !== "closed") c.close(); } catch {} });
  activePlayback.audioContexts = [];
};

const DEFAULT_BUTTONS: ButtonConfig[] = [
  { id: 1, label: "SOUND", icon: "🔊", color: "color-blue", actionType: "sound", value: "beep", args: [], volume: 100 },
  { id: 2, label: "NOTEPAD", icon: "📝", color: "color-yellow", actionType: "program", value: "notepad.exe", args: [], volume: 100 },
  { id: 3, label: "BROWSER", icon: "🌐", color: "color-purple", actionType: "link", value: "https://google.com", args: [], volume: 100 },
];

export default function App() {
  const [buttons, setButtons] = useState<ButtonConfig[]>([]);
  const [editingBtn, setEditingBtn] = useState<ButtonConfig | null>(null);
  const [showSettings, setShowSettings] = useState<boolean>(false);

  // Audio & Transparency settings
  const [devices, setDevices] = useState<{id: string, name: string}[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string>("default");
  const [monitorSound, setMonitorSound] = useState<boolean>(true);
  const [opacity, setOpacity] = useState<number>(100);

  const [alwaysOnTop, setAlwaysOnTop] = useState<boolean>(true);
  const [micPassthrough, setMicPassthrough] = useState<boolean>(false);
  const [micLevel, setMicLevel] = useState<number>(0);
  const [vbCableInstalled, setVbCableInstalled] = useState<boolean | null>(null);
  const [installingVbCable, setInstallingVbCable] = useState<boolean>(false);

  const [launchOnStartup, setLaunchOnStartup] = useState<boolean>(true);
  const [fullyClose, setFullyClose] = useState<boolean>(false);
  const fullyCloseRef = useRef(fullyClose);

  const micMonitorStreamRef = useRef<MediaStream | null>(null);
  const micMonitorCtxRef = useRef<AudioContext | null>(null);
  const micAnimFrameRef = useRef<number | null>(null);
  const micMonitorGenRef = useRef<number>(0);

  // Global hotkeys settings
  const [isRecordingHotkey, setIsRecordingHotkey] = useState<boolean>(false);

  // Dragging support for borderless window (pressing and dragging anywhere)
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  // Refs for static event listeners
  const buttonsRef = useRef<ButtonConfig[]>([]);
  const handleActionRef = useRef<(btn: ButtonConfig) => Promise<void>>(async () => {});
  const activeKeysRef = useRef<Set<number>>(new Set());
  const recordedKeysRef = useRef<Map<number, string>>(new Map());

  const syncHotkeysWithBackend = (updatedButtons: ButtonConfig[]) => {
    const hotkeys = updatedButtons
      .filter(b => b.hotkeyCodes !== undefined && b.hotkeyCodes.length > 0)
      .map(b => ({
        button_id: b.id,
        vk_codes: b.hotkeyCodes!
      }));
    invoke("update_hotkeys", { hotkeys });
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return; // Only left click drag
    
    const target = e.target as HTMLElement;
    // Do not initiate window drag when interacting with active inputs, buttons, or panels
    if (
      target.tagName === "INPUT" ||
      target.tagName === "SELECT" ||
      target.tagName === "OPTION" ||
      target.tagName === "TEXTAREA" ||
      target.closest(".btn-browse") ||
      target.closest(".window-control-btn") ||
      target.closest(".deck-btn") ||
      target.closest(".add-btn") ||
      target.closest(".panel-close-btn") ||
      target.closest(".edit-panel")
    ) {
      return;
    }
    
    dragStartRef.current = { x: e.clientX, y: e.clientY };
  };

  const handleMouseMove = async (e: React.MouseEvent) => {
    if (!dragStartRef.current) return;
    
    const dx = e.clientX - dragStartRef.current.x;
    const dy = e.clientY - dragStartRef.current.y;
    const distance = Math.sqrt(dx * dx + dy * dy);
    
    // Threshold of 5 pixels to distinguish a drag from a simple click trigger
    if (distance > 5) {
      dragStartRef.current = null; // Clear to prevent multiple triggers
      try {
        const appWindow = getCurrentWindow();
        await appWindow.startDragging();
      } catch (err) {
        console.error("Failed to start window dragging:", err);
      }
    }
  };

  const handleMouseUp = () => {
    dragStartRef.current = null;
  };


  useEffect(() => {
    // 1. Load buttons
    let initialButtons = DEFAULT_BUTTONS;
    const saved = localStorage.getItem("actionboard_buttons");
    if (saved) {
      try {
        const loaded: ButtonConfig[] = JSON.parse(saved);
        initialButtons = loaded.map(b => ({
          ...b,
          volume: b.volume !== undefined ? b.volume : 100
        }));
      } catch (e) {
        initialButtons = DEFAULT_BUTTONS;
      }
    }
    setButtons(initialButtons);

    // 2. Load monitor setting
    const savedMonitor = localStorage.getItem("actionboard_monitor_sound");
    if (savedMonitor !== null) {
      setMonitorSound(savedMonitor === "true");
    }

    // 3. Load opacity setting and apply to window
    const savedOpacity = localStorage.getItem("actionboard_opacity");
    let currentOpacity = 100;
    if (savedOpacity !== null) {
      currentOpacity = parseInt(savedOpacity);
      setOpacity(currentOpacity);
    }

    // 4. Load always-on-top setting
    const savedAot = localStorage.getItem("actionboard_always_on_top");
    const aot = savedAot !== null ? savedAot === "true" : true;
    setAlwaysOnTop(aot);
    invoke("set_always_on_top", { enabled: aot });

    loadAudioDevices();
    syncHotkeysWithBackend(initialButtons);

    const checkAutostart = async () => {
      try {
        const initialized = localStorage.getItem("actionboard_autostart_initialized");
        if (initialized !== "true") {
          await enable();
          localStorage.setItem("actionboard_autostart_initialized", "true");
          setLaunchOnStartup(true);
        } else {
          const enabled = await isEnabled();
          setLaunchOnStartup(enabled);
        }
      } catch (e) {
        console.error("Autostart check error", e);
      }
    };
    checkAutostart();

    const savedFullyClose = localStorage.getItem("actionboard_fully_close");
    if (savedFullyClose !== null) {
      setFullyClose(savedFullyClose === "true");
    }
  }, []);

  useEffect(() => {
    fullyCloseRef.current = fullyClose;
  }, [fullyClose]);

  useEffect(() => {
    const unlisten = getCurrentWindow().onCloseRequested(async (event) => {
      if (!fullyCloseRef.current) {
        event.preventDefault();
        const appWindow = getCurrentWindow();
        await appWindow.hide();
      } else {
        invoke("exit_app");
      }
    });
    return () => {
      unlisten.then(f => f());
    };
  }, []);

  // Auto-resize window to fit actual rendered content — DOM measurement avoids formula drift
  useLayoutEffect(() => {
    const grid = document.querySelector(".deck-grid") as HTMLElement | null;
    if (!grid) return;

    const gridW = grid.scrollWidth;
    const paddingH = 40; // 20px left + 20px right from grid-wrapper
    let width = gridW + paddingH + 8; // 8px buffer for border + border-radius
    let height = 128; // 32px title + 96px grid zone

    if (editingBtn) {
      height = 520;
      if (width < 480) width = 480;
    } else if (showSettings) {
      height = 400;
      if (width < 480) width = 480;
    }

    invoke("resize_window", { width, height });
  }, [buttons.length, editingBtn, showSettings]);

  // Listen to keyboard events to record a button's global hotkey combination
  useEffect(() => {
    if (!isRecordingHotkey || !editingBtn) {
      activeKeysRef.current.clear();
      recordedKeysRef.current.clear();
      return;
    }

    const handleKeyDown = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const keyCode = e.keyCode;
      const keyName = getFriendlyKeyName(e.key);

      activeKeysRef.current.add(keyCode);
      recordedKeysRef.current.set(keyCode, keyName);

      // Show current combo while keys are held
      const currentComboName = Array.from(recordedKeysRef.current.values()).join(" + ");
      setEditingBtn((prev) => {
        if (!prev) return null;
        return {
          ...prev,
          hotkeyName: currentComboName
        };
      });
    };

    const handleKeyUp = (e: KeyboardEvent) => {
      e.preventDefault();
      e.stopPropagation();

      const keyCode = e.keyCode;
      activeKeysRef.current.delete(keyCode);

      // Finalize when all keys are released
      if (activeKeysRef.current.size === 0 && recordedKeysRef.current.size > 0) {
        const finalKeyCodes = Array.from(recordedKeysRef.current.keys());
        const finalKeyNames = Array.from(recordedKeysRef.current.values()).join(" + ");

        setEditingBtn((prev) => {
          if (!prev) return null;
          return {
            ...prev,
            hotkeyCodes: finalKeyCodes,
            hotkeyName: finalKeyNames
          };
        });

        setIsRecordingHotkey(false);
      }
    };

    window.addEventListener("keydown", handleKeyDown, true);
    window.addEventListener("keyup", handleKeyUp, true);
    return () => {
      window.removeEventListener("keydown", handleKeyDown, true);
      window.removeEventListener("keyup", handleKeyUp, true);
    };
  }, [isRecordingHotkey]);

  // Dynamically control window focusability to keep game focused during sound triggers
  useEffect(() => {
    const isFocusable = editingBtn !== null || showSettings;
    
    const applyFocusability = async () => {
      try {
        await invoke("set_window_focusable", { focusable: isFocusable });
        if (isFocusable) {
          const appWindow = getCurrentWindow();
          await appWindow.setFocus();
        }
      } catch (err) {
        console.error("Failed to set window focusability:", err);
      }
    };

    applyFocusability();
  }, [editingBtn, showSettings]);

  const stopMicPassthrough = async () => {
    try { await invoke("stop_mic_passthrough_rs"); } catch {}
  };

  const startMicPassthrough = async (deviceId: string) => {
    try { await invoke("start_mic_passthrough_rs", { deviceName: deviceId }); } catch (e) {
      console.error("Failed to start mic passthrough:", e);
    }
  };

  const handleMicPassthroughChange = async (enabled: boolean) => {
    setMicPassthrough(enabled);
    localStorage.setItem("actionboard_mic_passthrough", enabled ? "true" : "false");
    if (enabled && selectedDevice !== "default") {
      await startMicPassthrough(selectedDevice);
    } else {
      await stopMicPassthrough();
    }
  };

  const loadAudioDevices = async () => {
    try {
      const deviceList = await invoke<{id: string, name: string}[]>("list_audio_output_devices_rs");
      setDevices(deviceList);

      let deviceId = "default";
      const savedDevice = localStorage.getItem("actionboard_output_device");
      if (savedDevice && deviceList.some(d => d.id === savedDevice)) {
        setSelectedDevice(savedDevice);
        deviceId = savedDevice;
      }

      const savedMic = localStorage.getItem("actionboard_mic_passthrough");
      if (savedMic === "true" && deviceId !== "default") {
        setMicPassthrough(true);
        await startMicPassthrough(deviceId);
      }
    } catch (e) {
      console.error("Error loading audio devices:", e);
    }
  };

  const saveToLocalStorage = (newButtons: ButtonConfig[]) => {
    localStorage.setItem("actionboard_buttons", JSON.stringify(newButtons));
  };

  const handleDeviceChange = async (deviceId: string) => {
    setSelectedDevice(deviceId);
    localStorage.setItem("actionboard_output_device", deviceId);
    await stopMicPassthrough();
    if (micPassthrough && deviceId !== "default") {
      await startMicPassthrough(deviceId);
    }
  };

  const handleMonitorChange = (enabled: boolean) => {
    setMonitorSound(enabled);
    localStorage.setItem("actionboard_monitor_sound", enabled ? "true" : "false");
  };

  const handleOpacityChange = (value: number) => {
    setOpacity(value);
    localStorage.setItem("actionboard_opacity", value.toString());
  };

  const stopMicMonitor = () => {
    micMonitorGenRef.current++;
    if (micAnimFrameRef.current) { cancelAnimationFrame(micAnimFrameRef.current); micAnimFrameRef.current = null; }
    if (micMonitorStreamRef.current) { micMonitorStreamRef.current.getTracks().forEach(t => t.stop()); micMonitorStreamRef.current = null; }
    const ctx = micMonitorCtxRef.current;
    micMonitorCtxRef.current = null;
    if (ctx && ctx.state !== "closed") { ctx.close().catch(() => {}); }
    setMicLevel(0);
  };

  const startMicMonitor = async () => {
    stopMicMonitor();
    const gen = micMonitorGenRef.current;
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      if (gen !== micMonitorGenRef.current) { stream.getTracks().forEach(t => t.stop()); return; }
      const ctx = new AudioContext();
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 512;
      ctx.createMediaStreamSource(stream).connect(analyser);
      micMonitorStreamRef.current = stream;
      micMonitorCtxRef.current = ctx;
      const buf = new Uint8Array(analyser.frequencyBinCount);
      let frameSkip = 0;
      const tick = () => {
        analyser.getByteTimeDomainData(buf);
        let sum = 0;
        for (let i = 0; i < buf.length; i++) { const v = (buf[i] - 128) / 128; sum += v * v; }
        if (++frameSkip >= 3) {
          frameSkip = 0;
          setMicLevel(Math.min(100, Math.round(Math.sqrt(sum / buf.length) * 400)));
        }
        micAnimFrameRef.current = requestAnimationFrame(tick);
      };
      tick();
    } catch (e) { console.error("Mic monitor failed:", e); }
  };

  const handleAlwaysOnTopChange = (enabled: boolean) => {
    setAlwaysOnTop(enabled);
    localStorage.setItem("actionboard_always_on_top", enabled ? "true" : "false");
    invoke("set_always_on_top", { enabled });
  };


  const handleAction = async (btn: ButtonConfig) => {
    if (editingBtn) return;
    
    const activeConfig = btn;
    if (activeConfig.actionType === "none") {
      startEditing(btn);
      return;
    }

    const vol = activeConfig.volume !== undefined ? activeConfig.volume : 100;

    try {
      await stopAllSounds();

      if (activeConfig.actionType === "sound") {
        if (activeConfig.value === "beep") {
          if (micPassthrough) {
            await invoke("inject_beep_rs", { volume: vol / 100 });
            if (monitorSound) await invoke("play_beep_rs", { deviceName: "default", volume: vol / 100 });
          } else {
            const promises = [invoke("play_beep_rs", { deviceName: selectedDevice, volume: vol / 100 })];
            if (monitorSound && selectedDevice !== "default") {
              promises.push(invoke("play_beep_rs", { deviceName: "default", volume: vol / 100 }));
            }
            await Promise.all(promises);
          }
        } else {
          if (!activeConfig.value) {
            alert("No audio file selected. Please configure a valid sound file path (or choose Built-in Beep).");
            return;
          }
          if (micPassthrough) {
            await invoke("inject_sound_rs", { path: activeConfig.value, volume: vol / 100 });
            if (monitorSound) await invoke("play_sound_rs", { path: activeConfig.value, deviceName: "default", volume: vol / 100 });
          } else {
            const promises = [invoke("play_sound_rs", { path: activeConfig.value, deviceName: selectedDevice, volume: vol / 100 })];
            if (monitorSound && selectedDevice !== "default") {
              promises.push(invoke("play_sound_rs", { path: activeConfig.value, deviceName: "default", volume: vol / 100 }));
            }
            await Promise.all(promises);
          }
        }
      } else if (activeConfig.actionType === "program") {
        await invoke("execute_program", { path: activeConfig.value, args: activeConfig.args });
      } else if (activeConfig.actionType === "link") {
        await invoke("execute_program", { path: "cmd.exe", args: ["/c", "start", activeConfig.value] });
      }
    } catch (e) {
      console.error(e);
      alert(`Action failed: ${e}`);
    }
  };

  useEffect(() => {
    buttonsRef.current = buttons;
    handleActionRef.current = handleAction;
  });

  useEffect(() => {
    return () => { stopMicPassthrough(); stopMicMonitor(); };
  }, []);

  // Listen to global hotkey events from Rust
  useEffect(() => {
    const unlisten = listen<number>("hotkey-pressed", (event) => {
      const buttonId = event.payload;
      const btn = buttonsRef.current.find(b => b.id === buttonId);
      if (btn) {
        handleActionRef.current(btn);
      }
    });
    return () => {
      unlisten.then(f => f());
    };
  }, []);

  const startEditing = (btn: ButtonConfig) => {
    stopMicMonitor();
    setShowSettings(false);
    setEditingBtn({ ...btn });
  };

  const cancelEditing = () => {
    setEditingBtn(null);
  };

  const saveEdit = () => {
    if (!editingBtn) return;
    const updated = buttons.map(b => b.id === editingBtn.id ? editingBtn : b);
    setButtons(updated);
    saveToLocalStorage(updated);
    syncHotkeysWithBackend(updated);
    cancelEditing();
  };

  const deleteButton = () => {
    if (!editingBtn) return;
    const updated = buttons.filter(b => b.id !== editingBtn.id);
    setButtons(updated);
    saveToLocalStorage(updated);
    syncHotkeysWithBackend(updated);
    setEditingBtn(null);
  };

  const addNewButton = () => {
    if (editingBtn || showSettings) return;

    const newId = buttons.length > 0 ? Math.max(...buttons.map(b => b.id)) + 1 : 1;
    const newBtn: ButtonConfig = {
      id: newId,
      label: "NEW SLOT",
      icon: "➕",
      color: "",
      actionType: "none",
      value: "",
      args: [],
      volume: 100
    };

    const updated = [...buttons, newBtn];
    setButtons(updated);
    saveToLocalStorage(updated);
    setEditingBtn(newBtn);
  };

  const checkVbCable = async () => {
    try {
      const installed = await invoke<boolean>("check_vbcable_rs");
      setVbCableInstalled(installed);
    } catch {
      setVbCableInstalled(false);
    }
  };

  const installVbCable = async () => {
    setInstallingVbCable(true);
    try {
      await invoke("install_vbcable_rs");
      await new Promise<void>(resolve => setTimeout(resolve, 2500));
      await checkVbCable();
      await loadAudioDevices();
    } catch (e) {
      alert(`VB-Cable install failed: ${e}`);
    } finally {
      setInstallingVbCable(false);
    }
  };

  const toggleSettings = () => {
    if (editingBtn) return;
    const next = !showSettings;
    setShowSettings(next);
    if (next) { startMicMonitor(); checkVbCable(); } else stopMicMonitor();
  };

  return (
    <div 
      className="streamdeck-container" 
      style={{ opacity: opacity / 100 }}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {/* Sleek cybernetic title bar */}
      <div className="title-bar">
        <div className="title-bar-left">
          <span className={`status-led ${(editingBtn || showSettings) ? "led-active" : "led-idle"}`} title="Overlay active state"></span>
          <span className="app-title">ACTIONBOARD</span>
        </div>
        
        <div className="title-bar-drag-zone" title="Drag to move ActionBoard"></div>
        
        <div className="title-bar-right">
          <button 
            type="button"
            className={`window-control-btn settings-btn ${showSettings ? "active" : ""}`}
            onClick={toggleSettings}
            title="Global Settings"
            disabled={!!editingBtn}
          >
            ⚙️
          </button>
          <button 
            type="button"
            className="window-control-btn minimize-btn"
            onClick={() => getCurrentWindow().minimize()}
            title="Minimize ActionBoard"
          >
            −
          </button>
          <button 
            type="button"
            className="window-control-btn close-btn"
            onClick={() => getCurrentWindow().close()}
            title="Close ActionBoard"
          >
            ✕
          </button>
        </div>
      </div>

      {/* Main Content Area */}
      <div className="main-content">
        <div className="grid-wrapper">
          <div className="deck-grid">
            {buttons.map((btn) => {
              const isEmpty = btn.actionType === "none";
              return (
                <div 
                  key={btn.id} 
                  className={`deck-btn ${isEmpty ? "empty-btn" : btn.color}`} 
                  onClick={() => handleAction(btn)}
                  onContextMenu={(e) => {
                    e.preventDefault();
                    startEditing(btn);
                  }}
                  title={isEmpty ? "Click to configure" : "Left-click to trigger, Right-click to edit"}
                >
                  <div className="btn-glow-layer"></div>
                  <div className="btn-shine-layer"></div>
                  <div className="btn-icon">{btn.icon}</div>
                  <div className="btn-label">{btn.label}</div>
                </div>
              );
            })}

            {/* Plus Add Button at the end */}
            <div 
              className="add-btn"
              onClick={addNewButton}
              title="Add new action key"
            >
              <div className="add-btn-icon">＋</div>
            </div>
          </div>
        </div>

        {/* Dynamic Edit Config Panel */}
        {editingBtn && (
          <div className="edit-panel">
            <div className="edit-header">
              <h3>Configure Button #{editingBtn.id}</h3>
              <button type="button" className="panel-close-btn" onClick={cancelEditing} title="Close Editor">✕</button>
            </div>
            
            <div className="edit-form">
              <div className="form-group row-group">
                <div>
                  <label>Label</label>
                  <input 
                    type="text" 
                    value={editingBtn.label} 
                    onChange={(e) => setEditingBtn({ ...editingBtn, label: e.target.value.toUpperCase() })} 
                    placeholder="LABEL"
                  />
                </div>
                <div>
                  <label>Icon</label>
                  <input 
                    type="text" 
                    maxLength={2}
                    value={editingBtn.icon} 
                    onChange={(e) => setEditingBtn({ ...editingBtn, icon: e.target.value })} 
                    placeholder="Emoji"
                  />
                </div>
                <div>
                  <label>Color Accent</label>
                  <select 
                    value={editingBtn.color} 
                    onChange={(e) => setEditingBtn({ ...editingBtn, color: e.target.value })}
                  >
                    <option value="">Default</option>
                    <option value="color-blue">Blue</option>
                    <option value="color-red">Red</option>
                    <option value="color-green">Green</option>
                    <option value="color-yellow">Yellow</option>
                    <option value="color-purple">Purple</option>
                  </select>
                </div>
              </div>

              <div className="form-group">
                <label>Action Type</label>
                <select 
                  value={editingBtn.actionType} 
                  onChange={(e) => setEditingBtn({ 
                    ...editingBtn, 
                    actionType: e.target.value as any,
                    value: "", 
                    args: [] 
                  })}
                >
                  <option value="none">None (Disabled)</option>
                  <option value="program">Launch Program</option>
                  <option value="link">Open Web Link</option>
                  <option value="sound">Play Sound</option>
                </select>
              </div>

              {editingBtn.actionType === "program" && (
                <>
                  <div className="form-group">
                    <label>Program File Path / Executable</label>
                    <input 
                      type="text" 
                      value={editingBtn.value} 
                      onChange={(e) => setEditingBtn({ ...editingBtn, value: e.target.value })} 
                      placeholder="e.g. notepad.exe"
                    />
                  </div>
                  <div className="form-group">
                    <label>Arguments (Comma Separated)</label>
                    <input 
                      type="text" 
                      value={editingBtn.args.join(", ")} 
                      onChange={(e) => setEditingBtn({ 
                        ...editingBtn, 
                        args: e.target.value.split(",").map(a => a.trim()).filter(Boolean) 
                      })} 
                      placeholder="e.g. --new-window, file.txt"
                    />
                  </div>
                </>
              )}

              {editingBtn.actionType === "link" && (
                <div className="form-group">
                  <label>Web URL</label>
                  <input 
                    type="text" 
                    value={editingBtn.value} 
                    onChange={(e) => setEditingBtn({ ...editingBtn, value: e.target.value })} 
                    placeholder="https://example.com"
                  />
                </div>
              )}

              {editingBtn.actionType === "sound" && (
                <>
                  <div className="form-group sound-volume-group">
                    <label className="range-label">
                      <span>Volume</span>
                      <span className="value-badge">{editingBtn.volume !== undefined ? editingBtn.volume : 100}%</span>
                    </label>
                    <input 
                      type="range" 
                      min="0" 
                      max="100" 
                      value={editingBtn.volume !== undefined ? editingBtn.volume : 100}
                      onChange={(e) => setEditingBtn({ ...editingBtn, volume: parseInt(e.target.value) })}
                      className="volume-slider"
                    />
                  </div>

                  <div className="form-group">
                    <label>Sound Source</label>
                    <select 
                      value={editingBtn.value === "beep" ? "beep" : "custom"} 
                      onChange={(e) => {
                        const val = e.target.value;
                        setEditingBtn({ 
                          ...editingBtn, 
                          value: val === "beep" ? "beep" : "" 
                        });
                      }}
                    >
                      <option value="beep">Built-in Beep</option>
                      <option value="custom">Custom Audio File (WAV/MP3)</option>
                    </select>
                  </div>
                  {editingBtn.value !== "beep" && (
                    <div className="form-group">
                      <label>Audio File Path</label>
                      <div className="input-with-action">
                        <input 
                          type="text" 
                          value={editingBtn.value} 
                          onChange={(e) => setEditingBtn({ ...editingBtn, value: e.target.value })} 
                          placeholder="e.g. C:\sounds\airhorn.mp3"
                        />
                        <button 
                          type="button"
                          className="btn-browse"
                          onClick={async () => {
                            try {
                              const path = await invoke<string>("select_audio_file");
                              if (path) {
                                setEditingBtn({ ...editingBtn, value: path });
                              }
                            } catch (e) {
                              console.error(e);
                            }
                          }}
                        >
                          Browse
                        </button>
                      </div>
                    </div>
                  )}
                </>
              )}

              {/* Global Hotkey Binder */}
              <div className="form-group hotkey-binder-group">
                <label>Global Hotkey Shortcut</label>
                <div className="input-with-action">
                  <input 
                    type="text" 
                    readOnly
                    value={isRecordingHotkey ? "Recording keys..." : (editingBtn.hotkeyName || "None")}
                    onClick={() => setIsRecordingHotkey(true)}
                    className={`hotkey-record-input ${isRecordingHotkey ? "recording" : ""}`}
                    placeholder="Click to bind hotkey..."
                  />
                  {editingBtn.hotkeyCodes && editingBtn.hotkeyCodes.length > 0 && (
                    <button 
                      type="button"
                      className="btn-clear-hotkey"
                      onClick={() => {
                        setEditingBtn({
                          ...editingBtn,
                          hotkeyCodes: [],
                          hotkeyName: "None"
                        });
                        setIsRecordingHotkey(false);
                      }}
                    >
                      Clear
                    </button>
                  )}
                </div>
                <span className="help-text">
                  {isRecordingHotkey 
                    ? "Press combinations on your keyboard (e.g. V + 1)..." 
                    : "Click above and hold keys to bind a shortcut. Release all keys to save."}
                </span>
              </div>
            </div>

            <div className="edit-footer">
              <button className="btn-clear" onClick={deleteButton}>Delete Key</button>
              <div className="footer-right">
                <button className="btn-cancel" onClick={cancelEditing}>Cancel</button>
                <button className="btn-save" onClick={saveEdit}>Save Action</button>
              </div>
            </div>
          </div>
        )}

        {/* Global Settings Panel */}
        {showSettings && (
          <div className="edit-panel">
            <div className="edit-header">
              <h3>Global System Settings</h3>
              <button type="button" className="panel-close-btn" onClick={toggleSettings} title="Close Settings">✕</button>
            </div>
            
            <div className="edit-form">
              {/* Opacity Transparency Slider */}
              <div className="form-group slider-group">
                <label className="range-label">
                  <span>Overlay Opacity</span>
                  <span className="value-badge">{opacity}%</span>
                </label>
                <input 
                  type="range" 
                  min="20" 
                  max="100" 
                  value={opacity}
                  onChange={(e) => handleOpacityChange(parseInt(e.target.value))}
                  className="opacity-slider"
                />
              </div>

              {/* Mic Level Meter */}
              <div className="form-group">
                <label style={{ display: "flex", justifyContent: "space-between" }}>
                  <span>Microphone Input</span>
                  <span style={{ opacity: 0.5, fontSize: 10 }}>{micLevel > 0 ? "● LIVE" : "○ silent"}</span>
                </label>
                <div style={{ height: 10, background: "rgba(255,255,255,0.08)", borderRadius: 5, overflow: "hidden" }}>
                  <div style={{
                    height: "100%",
                    width: `${micLevel}%`,
                    background: micLevel > 80 ? "#ff4444" : micLevel > 50 ? "#ffaa00" : "#44dd88",
                    borderRadius: 5,
                    transition: "width 0.05s linear"
                  }} />
                </div>
              </div>

              {/* Virtual Audio Cable Status */}
              <div className="form-group" style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
                <label style={{ margin: 0 }}>
                  Virtual Audio Cable
                  <span style={{ opacity: 0.5, fontSize: 10, display: "block" }}>Required to route sounds as mic input</span>
                </label>
                {vbCableInstalled === null ? (
                  <span style={{ opacity: 0.4, fontSize: 11 }}>Checking...</span>
                ) : vbCableInstalled ? (
                  <span style={{ color: "#44dd88", fontSize: 11, fontWeight: 600 }}>✓ Installed</span>
                ) : (
                  <button
                    type="button"
                    className="btn-save"
                    style={{ padding: "4px 12px", fontSize: 11 }}
                    disabled={installingVbCable}
                    onClick={installVbCable}
                  >
                    {installingVbCable ? "Installing..." : "Install Driver"}
                  </button>
                )}
              </div>

              {/* Audio Output Selector */}
              <div className="form-group">
                <label>Audio Output Device</label>
                <select 
                  value={selectedDevice} 
                  onChange={(e) => handleDeviceChange(e.target.value)}
                >
                  <option value="default">Default System Audio Device</option>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </div>

              {/* Hear Yourself Option */}
              <div className="form-group checkbox-group">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={monitorSound}
                    onChange={(e) => handleMonitorChange(e.target.checked)}
                  />
                  <span>Monitor output sound in headset (Hear self)</span>
                </label>
              </div>

              {/* Mic Passthrough — route real mic into the selected virtual device */}
              <div className="form-group checkbox-group">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={micPassthrough}
                    disabled={selectedDevice === "default"}
                    onChange={(e) => handleMicPassthroughChange(e.target.checked)}
                  />
                  <span>
                    Mic passthrough to output device
                    {selectedDevice === "default" && <span style={{ opacity: 0.5 }}> (select a device above)</span>}
                  </span>
                </label>
              </div>

              {/* Always On Top */}
              <div className="form-group checkbox-group">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={alwaysOnTop}
                    onChange={(e) => handleAlwaysOnTopChange(e.target.checked)}
                  />
                  <span>Always on top</span>
                </label>
              </div>

              {/* Launch on Startup */}
              <div className="form-group checkbox-group">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={launchOnStartup}
                    onChange={async (e) => {
                      const enabled = e.target.checked;
                      setLaunchOnStartup(enabled);
                      try {
                        if (enabled) await enable();
                        else await disable();
                      } catch(err) { console.error(err); }
                    }}
                  />
                  <span>Launch ActionBoard on Windows startup</span>
                </label>
              </div>

              {/* Fully Close on X */}
              <div className="form-group checkbox-group">
                <label className="checkbox-label">
                  <input
                    type="checkbox"
                    checked={fullyClose}
                    onChange={(e) => {
                      const enabled = e.target.checked;
                      setFullyClose(enabled);
                      localStorage.setItem("actionboard_fully_close", enabled ? "true" : "false");
                    }}
                  />
                  <span>Fully close ActionBoard when clicking X (otherwise minimizes to tray)</span>
                </label>
              </div>

            </div>

            <div className="edit-footer" style={{ justifyContent: "flex-end" }}>
              <button className="btn-cancel" onClick={toggleSettings}>Close Settings</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
