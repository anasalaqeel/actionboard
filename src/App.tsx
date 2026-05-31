import { useState, useEffect, useLayoutEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { listen } from "@tauri-apps/api/event";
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

const playBeep = async (volume: number = 100, deviceId?: string) => {
  return new Promise<void>(async (resolve) => {
    const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
    activePlayback.audioContexts.push(ctx);
    
    if (ctx.state === "suspended") {
      await ctx.resume();
    }
    
    if (deviceId && deviceId !== "default" && deviceId.trim() !== "" && typeof (ctx as any).setSinkId === "function") {
      try {
        await (ctx as any).setSinkId(deviceId);
      } catch (e) {
        console.error("Failed to set sink ID for AudioContext:", e);
      }
    }

    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    
    osc.type = "sine";
    osc.frequency.setValueAtTime(523.25, ctx.currentTime);
    osc.frequency.setValueAtTime(659.25, ctx.currentTime + 0.1);
    
    const volumeMultiplier = volume / 100;
    gain.gain.setValueAtTime(0.2 * volumeMultiplier, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime + 0.4);
    
    osc.connect(gain);
    gain.connect(ctx.destination);
    
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
    
    setTimeout(() => {
      activePlayback.audioContexts = activePlayback.audioContexts.filter(c => c !== ctx);
      resolve();
    }, 400);
  });
};

const getMimeType = (path: string) => {
  const ext = path.split(".").pop()?.toLowerCase();
  if (ext === "mp3") return "audio/mpeg";
  if (ext === "wav") return "audio/wav";
  if (ext === "ogg") return "audio/ogg";
  return "audio/mpeg";
};

const base64ToBlob = (base64: string, mimeType: string) => {
  const byteCharacters = atob(base64);
  const byteNumbers = new Array(byteCharacters.length);
  for (let i = 0; i < byteCharacters.length; i++) {
    byteNumbers[i] = byteCharacters.charCodeAt(i);
  }
  const byteArray = new Uint8Array(byteNumbers);
  return new Blob([byteArray], { type: mimeType });
};

const playCustomAudio = async (base64Data: string, filePath: string, volume: number = 100, deviceId?: string) => {
  return new Promise<void>(async (resolve, reject) => {
    try {
      const mimeType = getMimeType(filePath);
      const blob = base64ToBlob(base64Data, mimeType);
      const url = URL.createObjectURL(blob);
      const audio = new Audio(url);
      
      activePlayback.audioElements.push(audio);
      audio.onended = () => {
        activePlayback.audioElements = activePlayback.audioElements.filter(a => a !== audio);
        URL.revokeObjectURL(url);
        resolve();
      };
      
      audio.onerror = (e) => {
        activePlayback.audioElements = activePlayback.audioElements.filter(a => a !== audio);
        URL.revokeObjectURL(url);
        reject(e);
      };

      audio.volume = volume / 100;
      
      if (deviceId && deviceId !== "default" && deviceId.trim() !== "" && typeof (audio as any).setSinkId === "function") {
        try {
          await (audio as any).setSinkId(deviceId);
        } catch (e) {
          console.error("Failed to set sink ID for HTMLAudioElement:", e);
        }
      }
      
      await audio.play();
    } catch (e) {
      console.error("Failed to play custom audio on frontend:", e);
      reject(e);
    }
  });
};

interface ActivePlayback {
  audioElements: HTMLAudioElement[];
  audioContexts: AudioContext[];
}

const activePlayback: ActivePlayback = {
  audioElements: [],
  audioContexts: []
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

const stopAllSounds = () => {
  activePlayback.audioElements.forEach((audio) => {
    try {
      audio.pause();
      audio.currentTime = 0;
    } catch (e) {
      console.error("Error stopping HTMLAudioElement:", e);
    }
  });
  activePlayback.audioElements = [];

  activePlayback.audioContexts.forEach((ctx) => {
    try {
      if (ctx.state !== "closed") {
        ctx.close();
      }
    } catch (e) {
      console.error("Error closing AudioContext:", e);
    }
  });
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
  const [devices, setDevices] = useState<MediaDeviceInfo[]>([]);
  const [selectedDevice, setSelectedDevice] = useState<string>("default");
  const [monitorSound, setMonitorSound] = useState<boolean>(true);
  const [opacity, setOpacity] = useState<number>(100);

  const [alwaysOnTop, setAlwaysOnTop] = useState<boolean>(true);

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
      height = 360;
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

  const loadAudioDevices = async () => {
    try {
      await navigator.mediaDevices.getUserMedia({ audio: true }).catch(() => {});
      const allDevices = await navigator.mediaDevices.enumerateDevices();
      const outputDevices = allDevices.filter(d => d.kind === "audiooutput");
      setDevices(outputDevices);

      const savedDevice = localStorage.getItem("actionboard_output_device");
      if (savedDevice && outputDevices.some(d => d.deviceId === savedDevice)) {
        setSelectedDevice(savedDevice);
      }
    } catch (e) {
      console.error("Error loading audio devices:", e);
    }
  };

  const saveToLocalStorage = (newButtons: ButtonConfig[]) => {
    localStorage.setItem("actionboard_buttons", JSON.stringify(newButtons));
  };

  const handleDeviceChange = (deviceId: string) => {
    setSelectedDevice(deviceId);
    localStorage.setItem("actionboard_output_device", deviceId);
  };

  const handleMonitorChange = (enabled: boolean) => {
    setMonitorSound(enabled);
    localStorage.setItem("actionboard_monitor_sound", enabled ? "true" : "false");
  };

  const handleOpacityChange = (value: number) => {
    setOpacity(value);
    localStorage.setItem("actionboard_opacity", value.toString());
  };

  const handleAlwaysOnTopChange = (enabled: boolean) => {
    setAlwaysOnTop(enabled);
    localStorage.setItem("actionboard_always_on_top", enabled ? "true" : "false");
    invoke("set_always_on_top", { enabled });
  };



  const handleAction = async (btn: ButtonConfig) => {
    if (editingBtn || showSettings) return; // Prevent action triggering while in configurations
    
    const activeConfig = btn;
    if (activeConfig.actionType === "none") {
      startEditing(btn);
      return;
    }

    const vol = activeConfig.volume !== undefined ? activeConfig.volume : 100;

    try {
      stopAllSounds();

      if (activeConfig.actionType === "sound") {
        if (activeConfig.value === "beep") {
          const promises = [];
          promises.push(playBeep(vol, selectedDevice));
          if (monitorSound && selectedDevice !== "default") {
            promises.push(playBeep(vol, "default"));
          }
          await Promise.all(promises);
        } else {
          if (!activeConfig.value) {
            alert("No audio file selected. Please configure a valid sound file path (or choose Built-in Beep).");
            return;
          }
          const base64 = await invoke<string>("load_audio_file", { path: activeConfig.value });
          
          const promises = [];
          promises.push(playCustomAudio(base64, activeConfig.value, vol, selectedDevice));
          if (monitorSound && selectedDevice !== "default") {
            promises.push(playCustomAudio(base64, activeConfig.value, vol, "default"));
          }
          await Promise.all(promises);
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

  const toggleSettings = () => {
    if (editingBtn) return;
    setShowSettings(prev => !prev);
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
            className="window-control-btn close-btn"
            onClick={() => invoke("exit_app")}
            title="Exit ActionBoard"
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

              {/* Audio Output Selector */}
              <div className="form-group">
                <label>Audio Output Device</label>
                <select 
                  value={selectedDevice} 
                  onChange={(e) => handleDeviceChange(e.target.value)}
                >
                  <option value="default">Default System Audio Device</option>
                  {devices.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>
                      {d.label || `Audio Device (${d.deviceId.slice(0, 5)})`}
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
