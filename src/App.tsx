import { useState, useEffect, useRef } from "react";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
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
}

const playBeep = async (volume: number = 100, deviceId?: string) => {
  const ctx = new (window.AudioContext || (window as any).webkitAudioContext)();
  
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
  try {
    const mimeType = getMimeType(filePath);
    const blob = base64ToBlob(base64Data, mimeType);
    const url = URL.createObjectURL(blob);
    const audio = new Audio(url);
    
    activePlayback.audioElements.push(audio);
    audio.onended = () => {
      activePlayback.audioElements = activePlayback.audioElements.filter(a => a !== audio);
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
    alert("Audio playback failed: " + e);
  }
};

interface ActivePlayback {
  audioElements: HTMLAudioElement[];
  audioContexts: AudioContext[];
}

const activePlayback: ActivePlayback = {
  audioElements: [],
  audioContexts: []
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

  // Dragging support for borderless window (pressing and dragging anywhere)
  const dragStartRef = useRef<{ x: number; y: number } | null>(null);

  const handleMouseDown = (e: React.MouseEvent) => {
    if (e.button !== 0) return; // Only left click drag
    
    const target = e.target as HTMLElement;
    // Do not initiate window drag when interacting with actual inputs, select options, or the close/settings control buttons
    if (
      target.tagName === "INPUT" ||
      target.tagName === "SELECT" ||
      target.tagName === "OPTION" ||
      target.tagName === "TEXTAREA" ||
      target.closest(".btn-browse") ||
      target.closest(".close-toggle-btn") ||
      target.closest(".settings-toggle-btn")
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

  // Resize Tauri window dynamically based on state (no borders overhead for frameless window)
  const adjustWindowSize = (isEditing: boolean, isSettings: boolean, buttonCount: number) => {
    const totalSlots = buttonCount + 1; // buttons + Add button
    const padding = 24; // left/right padding of wrapper
    const baseWidth = (72 * totalSlots) + (8 * (totalSlots - 1)) + padding;
    
    let width = baseWidth;
    let height = 88; // Tightly fits 72px buttons + 8px top/bottom padding
    
    if (isEditing) {
      height = 410;
      if (width < 450) width = 450;
    } else if (isSettings) {
      height = 220;
      if (width < 450) width = 450;
    }
    
    invoke("resize_window", { width, height });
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
    
    // Auto size on startup
    adjustWindowSize(false, false, initialButtons.length);

    loadAudioDevices();
  }, []);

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
          await playBeep(vol, selectedDevice);
          if (monitorSound && selectedDevice !== "default") {
            await playBeep(vol, "default");
          }
        } else {
          if (!activeConfig.value) {
            alert("No audio file selected. Please configure a valid sound file path (or choose Built-in Beep).");
            return;
          }
          const base64 = await invoke<string>("load_audio_file", { path: activeConfig.value });
          await playCustomAudio(base64, activeConfig.value, vol, selectedDevice);
          if (monitorSound && selectedDevice !== "default") {
            await playCustomAudio(base64, activeConfig.value, vol, "default");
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

  const startEditing = (btn: ButtonConfig) => {
    setShowSettings(false); // Close settings panel if open
    setEditingBtn({ ...btn });
    adjustWindowSize(true, false, buttons.length);
  };

  const cancelEditing = () => {
    setEditingBtn(null);
    adjustWindowSize(false, false, buttons.length);
  };

  const saveEdit = () => {
    if (!editingBtn) return;
    const updated = buttons.map(b => b.id === editingBtn.id ? editingBtn : b);
    setButtons(updated);
    saveToLocalStorage(updated);
    cancelEditing();
  };

  const deleteButton = () => {
    if (!editingBtn) return;
    const updated = buttons.filter(b => b.id !== editingBtn.id);
    setButtons(updated);
    saveToLocalStorage(updated);
    setEditingBtn(null);
    adjustWindowSize(false, false, updated.length);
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
    adjustWindowSize(true, false, updated.length);
  };

  const toggleSettings = () => {
    if (editingBtn) return; // Prevent setting toggle while configuring a button
    
    const nextState = !showSettings;
    setShowSettings(nextState);
    adjustWindowSize(false, nextState, buttons.length);
  };

  return (
    <div 
      className="streamdeck-container" 
      style={{ opacity: opacity / 100 }}
      onMouseDown={handleMouseDown}
      onMouseMove={handleMouseMove}
      onMouseUp={handleMouseUp}
    >
      {/* 1xN button deck area + Add Button + Settings Button */}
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
                <div className="btn-icon">{btn.icon}</div>
                <div className="btn-label">{btn.label}</div>
              </div>
            );
          })}

          {/* Plus Add Button at the end */}
          <div 
            className="add-btn"
            onClick={addNewButton}
            title="Click to add a new action button"
          >
            <div className="add-btn-icon">＋</div>
          </div>
        </div>
      </div>

      {/* Floating Settings Button (Out of the main key layout) */}
      <button 
        type="button"
        className={`settings-toggle-btn ${showSettings ? "active" : ""}`}
        onClick={toggleSettings}
        title="Open Global Settings"
      >
        ⚙️
      </button>

      {/* Floating Close Button */}
      <button 
        type="button"
        className="close-toggle-btn"
        onClick={() => invoke("exit_app")}
        title="Close Application"
      >
        ✕
      </button>

      {/* Dynamic Edit Config Panel */}
      {editingBtn && (
        <div className="edit-panel">
          <div className="edit-header">
            <h3>Configure Button #{editingBtn.id}</h3>
          </div>
          
          <div className="edit-form">
            <div className="form-group row-group">
              <div>
                <label>Label</label>
                <input 
                  type="text" 
                  value={editingBtn.label} 
                  onChange={(e) => setEditingBtn({ ...editingBtn, label: e.target.value.toUpperCase() })} 
                  placeholder="Button label"
                />
              </div>
              <div>
                <label>Icon (Emoji)</label>
                <input 
                  type="text" 
                  maxLength={2}
                  value={editingBtn.icon} 
                  onChange={(e) => setEditingBtn({ ...editingBtn, icon: e.target.value })} 
                  placeholder="Emoji"
                />
              </div>
              <div>
                <label>Color</label>
                <select 
                  value={editingBtn.color} 
                  onChange={(e) => setEditingBtn({ ...editingBtn, color: e.target.value })}
                >
                  <option value="">Default (Dark)</option>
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
                    placeholder="e.g. notepad.exe or C:\Program Files\App\app.exe"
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
                <div className="form-group" style={{ margin: "4px 0 8px 0" }}>
                  <label style={{ display: "flex", justifyContent: "space-between", fontSize: "10px", fontWeight: 700, color: "var(--text-dim)" }}>
                    <span>Volume</span>
                    <span>{editingBtn.volume !== undefined ? editingBtn.volume : 100}%</span>
                  </label>
                  <input 
                    type="range" 
                    min="0" 
                    max="100" 
                    value={editingBtn.volume !== undefined ? editingBtn.volume : 100}
                    onChange={(e) => setEditingBtn({ ...editingBtn, volume: parseInt(e.target.value) })}
                    style={{ cursor: "pointer", padding: 0, width: "100%", accentColor: "#3b82f6" }}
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
                    <div style={{ display: "flex", gap: "8px" }}>
                      <input 
                        type="text" 
                        value={editingBtn.value} 
                        onChange={(e) => setEditingBtn({ ...editingBtn, value: e.target.value })} 
                        placeholder="e.g. C:\sounds\airhorn.mp3"
                        style={{ flexGrow: 1 }}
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
          </div>

          <div className="edit-footer">
            <button className="btn-clear" onClick={deleteButton}>Delete Button</button>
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
          </div>
          
          <div className="edit-form">
            {/* Opacity Transparency Slider */}
            <div className="form-group">
              <label style={{ display: "flex", justifyContent: "space-between" }}>
                <span>Overlay Transparency</span>
                <span>{opacity}%</span>
              </label>
              <input 
                type="range" 
                min="20" 
                max="100" 
                value={opacity}
                onChange={(e) => handleOpacityChange(parseInt(e.target.value))}
                style={{ cursor: "pointer", padding: 0, width: "100%", accentColor: "#3b82f6" }}
              />
            </div>

            {/* Audio Output Selector */}
            <div className="form-group">
              <label>Default Output Audio Device</label>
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
            <div className="form-group" style={{ margin: "2px 0 6px 0" }}>
              <label style={{ display: "flex", alignItems: "center", gap: "8px", cursor: "pointer", fontSize: "11px", color: "var(--text-dim)" }}>
                <input 
                  type="checkbox" 
                  checked={monitorSound} 
                  onChange={(e) => handleMonitorChange(e.target.checked)} 
                  style={{ cursor: "pointer", width: "auto", margin: 0 }}
                />
                <span>Hear sound in my headphones too (Monitor)</span>
              </label>
            </div>
          </div>

          <div className="edit-footer" style={{ justifyContent: "flex-end" }}>
            <button className="btn-cancel" onClick={toggleSettings}>Close Settings</button>
          </div>
        </div>
      )}
    </div>
  );
}
