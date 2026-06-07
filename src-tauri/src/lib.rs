use std::collections::VecDeque;
use std::sync::{Arc, Mutex, OnceLock};
use std::sync::atomic::{AtomicU64, Ordering};
use std::thread;
use std::time::Duration;
use tauri::Emitter;
use cpal::traits::{DeviceTrait, HostTrait};
use rodio::{Decoder, OutputStream, Sink, Source};
use std::io::BufReader;

#[derive(Clone)]
struct HotkeyConfig {
    button_id: u32,
    vk_codes: Vec<u8>,
}

static ACTIVE_HOTKEYS: OnceLock<Mutex<Vec<HotkeyConfig>>> = OnceLock::new();

#[derive(Clone, serde::Deserialize)]
struct HotkeyInput {
    button_id: u32,
    vk_codes: Vec<u8>,
}

#[tauri::command]
fn update_hotkeys(hotkeys: Vec<HotkeyInput>) {
    let list: Vec<HotkeyConfig> = hotkeys.into_iter().map(|h| HotkeyConfig {
        button_id: h.button_id,
        vk_codes: h.vk_codes,
    }).collect();
    
    let m = ACTIVE_HOTKEYS.get_or_init(|| Mutex::new(Vec::new()));
    if let Ok(mut guard) = m.lock() {
        *guard = list;
    }
}

#[cfg(target_os = "windows")]
extern "system" {
    fn GetAsyncKeyState(v_key: i32) -> i16;
}

fn start_hotkey_listener(app_handle: tauri::AppHandle) {
    #[cfg(target_os = "windows")]
    thread::spawn(move || {
        let mut prev_active = std::collections::HashMap::new();
        loop {
            thread::sleep(Duration::from_millis(15));
            
            let hotkeys = if let Some(m) = ACTIVE_HOTKEYS.get() {
                if let Ok(guard) = m.lock() {
                    guard.clone()
                } else {
                    Vec::new()
                }
            } else {
                Vec::new()
            };
            
            for hk in hotkeys {
                if hk.vk_codes.is_empty() {
                    continue;
                }
                
                // Combination is active only if ALL keys are held down simultaneously
                let is_active = hk.vk_codes.iter().all(|&vk| {
                    let val = unsafe { GetAsyncKeyState(vk as i32) };
                    val < 0
                });
                
                let was_active = *prev_active.get(&hk.button_id).unwrap_or(&false);
                
                if is_active && !was_active {
                    let _ = app_handle.emit("hotkey-pressed", hk.button_id);
                }
                
                prev_active.insert(hk.button_id, is_active);
            }
        }
    });
    #[cfg(not(target_os = "windows"))]
    let _ = app_handle;
}

#[tauri::command]
fn execute_program(path: String, args: Vec<String>) -> Result<String, String> {
    use std::process::Command;
    match Command::new(&path).args(args).spawn() {
        Ok(_) => Ok(format!("Successfully launched {}", path)),
        Err(e) => Err(format!("Failed to launch {}: {}", path, e)),
    }
}

#[tauri::command]
fn exit_app() {
    std::process::exit(0);
}

#[tauri::command]
fn resize_window(window: tauri::Window, width: f64, height: f64) {
    let _ = window.set_size(tauri::Size::Logical(tauri::LogicalSize::new(width, height)));
}

#[tauri::command]
fn set_always_on_top(window: tauri::Window, enabled: bool) {
    let _ = window.set_always_on_top(enabled);
}

#[tauri::command]
fn set_window_focusable(window: tauri::Window, focusable: bool) {
    #[cfg(target_os = "windows")]
    {
        use raw_window_handle::HasWindowHandle;
        use raw_window_handle::RawWindowHandle;
        
        if let Ok(handle) = window.window_handle() {
            if let RawWindowHandle::Win32(h) = handle.as_raw() {
                let hwnd = h.hwnd.get();
                
                extern "system" {
                    fn GetWindowLongPtrW(hwnd: isize, n_index: i32) -> isize;
                    fn SetWindowLongPtrW(hwnd: isize, n_index: i32, dw_new_long: isize) -> isize;
                    fn SetWindowPos(hwnd: isize, hwnd_insert_after: isize, x: i32, y: i32, cx: i32, cy: i32, flags: u32) -> i32;
                }
                
                const GWL_EXSTYLE: i32 = -20;
                const WS_EX_NOACTIVATE: isize = 0x08000000;
                const SWP_NOSIZE: u32 = 0x0001;
                const SWP_NOMOVE: u32 = 0x0002;
                const SWP_NOZORDER: u32 = 0x0004;
                const SWP_FRAMECHANGED: u32 = 0x0020;
                const SWP_NOACTIVATE: u32 = 0x0010;
                
                unsafe {
                    let current_style = GetWindowLongPtrW(hwnd, GWL_EXSTYLE);
                    let new_style = if focusable {
                        current_style & !WS_EX_NOACTIVATE
                    } else {
                        current_style | WS_EX_NOACTIVATE
                    };
                    SetWindowLongPtrW(hwnd, GWL_EXSTYLE, new_style);
                    SetWindowPos(hwnd, 0, 0, 0, 0, 0, SWP_NOSIZE | SWP_NOMOVE | SWP_NOZORDER | SWP_FRAMECHANGED | if focusable { 0 } else { SWP_NOACTIVATE });
                }
            }
        }
    }
    #[cfg(not(target_os = "windows"))]
    let _ = (window, focusable);
}

fn to_base64(bytes: &[u8]) -> String {
    const CHARSET: &[u8; 64] = b"ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/";
    let mut result = String::with_capacity((bytes.len() + 2) / 3 * 4);
    let mut i = 0;
    while i < bytes.len() {
        let b0 = bytes[i];
        let b1 = if i + 1 < bytes.len() { bytes[i + 1] } else { 0 };
        let b2 = if i + 2 < bytes.len() { bytes[i + 2] } else { 0 };

        let chunk = ((b0 as u32) << 16) | ((b1 as u32) << 8) | (b2 as u32);

        result.push(CHARSET[((chunk >> 18) & 63) as usize] as char);
        result.push(CHARSET[((chunk >> 12) & 63) as usize] as char);

        if i + 1 < bytes.len() {
            result.push(CHARSET[((chunk >> 6) & 63) as usize] as char);
        } else {
            result.push('=');
        }

        if i + 2 < bytes.len() {
            result.push(CHARSET[(chunk & 63) as usize] as char);
        } else {
            result.push('=');
        }
        i += 3;
    }
    result
}

#[tauri::command]
fn load_audio_file(path: String) -> Result<String, String> {
    use std::fs;
    let metadata = fs::metadata(&path).map_err(|e| e.to_string())?;
    if metadata.len() > 15 * 1024 * 1024 {
        return Err("File is too large (max 15MB)".to_string());
    }
    let bytes = fs::read(&path).map_err(|e| e.to_string())?;
    Ok(to_base64(&bytes))
}

#[tauri::command]
fn select_audio_file(window: tauri::Window) -> Result<String, String> {
    use std::process::Command;
    
    // Temporarily turn off Always-On-Top so the file dialog opens in front
    let _ = window.set_always_on_top(false);

    let script = "Add-Type -AssemblyName System.Windows.Forms; $dialog = New-Object System.Windows.Forms.OpenFileDialog; $dialog.Filter = 'Audio Files (*.mp3;*.wav)|*.mp3;*.wav'; $dialog.Title = 'Select ActionBoard Sound'; if ($dialog.ShowDialog() -eq 'OK') { Write-Output $dialog.FileName }";
    
    let result = match Command::new("powershell.exe").args(&["-Command", script]).output() {
        Ok(output) => {
            let path = String::from_utf8_lossy(&output.stdout).trim().to_string();
            Ok(path)
        }
        Err(e) => Err(format!("Failed to open file dialog: {}", e)),
    };

    // Restore Always-On-Top
    let _ = window.set_always_on_top(true);
    
    result
}

// ── Audio backend ──────────────────────────────────────────────────────────

static ACTIVE_SINKS: OnceLock<Mutex<Vec<Arc<Sink>>>> = OnceLock::new();
static MIC_STOP_TX: OnceLock<Mutex<Option<std::sync::mpsc::Sender<()>>>> = OnceLock::new();
static INJECT_BUFFER: OnceLock<Mutex<VecDeque<f32>>> = OnceLock::new();
static PASSTHROUGH_FMT: OnceLock<Mutex<Option<(u32, u16)>>> = OnceLock::new();
static PASSTHROUGH_ID: AtomicU64 = AtomicU64::new(0);

fn get_active_sinks() -> &'static Mutex<Vec<Arc<Sink>>> {
    ACTIVE_SINKS.get_or_init(|| Mutex::new(Vec::new()))
}

fn get_inject_buffer() -> &'static Mutex<VecDeque<f32>> {
    INJECT_BUFFER.get_or_init(|| Mutex::new(VecDeque::with_capacity(192000)))
}

fn get_passthrough_fmt() -> &'static Mutex<Option<(u32, u16)>> {
    PASSTHROUGH_FMT.get_or_init(|| Mutex::new(None))
}

fn get_output_device(name: &str) -> Option<cpal::Device> {
    let host = cpal::default_host();
    if name == "default" || name.is_empty() {
        host.default_output_device()
    } else {
        host.output_devices().ok()
            .and_then(|mut it| it.find(|d| d.name().ok().as_deref() == Some(name)))
            .or_else(|| host.default_output_device())
    }
}

fn play_on_device<S>(device_name: String, volume: f32, make_source: S)
where
    S: FnOnce(u32, u16) -> rodio::buffer::SamplesBuffer<f32> + Send + 'static,
{
    thread::spawn(move || {
        let device = match get_output_device(&device_name) { Some(d) => d, None => return };
        let config = match device.default_output_config() { Ok(c) => c, Err(_) => return };
        match OutputStream::try_from_device(&device) {
            Ok((_stream, handle)) => match Sink::try_new(&handle) {
                Ok(sink) => {
                    let sink = Arc::new(sink);
                    get_active_sinks().lock().unwrap().push(Arc::clone(&sink));
                    sink.set_volume(volume);
                    sink.append(make_source(config.sample_rate().0, config.channels()));
                    sink.sleep_until_end();
                    get_active_sinks().lock().unwrap().retain(|s| !Arc::ptr_eq(s, &sink));
                }
                Err(_) => {}
            },
            Err(_) => {}
        }
    });
}

fn generate_beep(sample_rate: u32, channels: u16) -> rodio::buffer::SamplesBuffer<f32> {
    use std::f32::consts::PI;
    let dur = 0.4_f32;
    let n = (sample_rate as f32 * dur) as usize;
    let ch = channels as usize;
    let mut samples = Vec::with_capacity(n * ch);
    for i in 0..n {
        let t = i as f32 / sample_rate as f32;
        let freq = if t < 0.1 { 523.25_f32 } else { 659.25_f32 };
        let env = if t < 0.02 { t / 0.02 } else { (1.0 - t / dur).max(0.0) };
        let s = (2.0 * PI * freq * t).sin() * env * 0.6;
        for _ in 0..ch { samples.push(s); }
    }
    rodio::buffer::SamplesBuffer::new(channels, sample_rate, samples)
}

#[tauri::command]
fn list_audio_output_devices_rs() -> Vec<serde_json::Value> {
    let host = cpal::default_host();
    let mut result = vec![serde_json::json!({"id": "default", "name": "Default System Device"})];
    if let Ok(devices) = host.output_devices() {
        for d in devices {
            if let Ok(name) = d.name() {
                result.push(serde_json::json!({ "id": name.clone(), "name": name }));
            }
        }
    }
    result
}

#[tauri::command]
fn play_beep_rs(device_name: String, volume: f32) {
    play_on_device(device_name, volume, generate_beep);
}

#[tauri::command]
fn play_sound_rs(path: String, device_name: String, volume: f32) -> Result<(), String> {
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    thread::spawn(move || {
        let device = match get_output_device(&device_name) { Some(d) => d, None => return };
        match OutputStream::try_from_device(&device) {
            Ok((_stream, handle)) => match Sink::try_new(&handle) {
                Ok(sink) => {
                    let sink = Arc::new(sink);
                    get_active_sinks().lock().unwrap().push(Arc::clone(&sink));
                    let cursor = std::io::Cursor::new(bytes);
                    match Decoder::new(BufReader::new(cursor)) {
                        Ok(src) => {
                            sink.set_volume(volume);
                            sink.append(src.convert_samples::<f32>());
                            sink.sleep_until_end();
                        }
                        Err(e) => eprintln!("Decode error: {e}"),
                    }
                    get_active_sinks().lock().unwrap().retain(|s| !Arc::ptr_eq(s, &sink));
                }
                Err(_) => {}
            },
            Err(e) => eprintln!("OutputStream error: {e}"),
        }
    });
    Ok(())
}

#[tauri::command]
fn stop_all_sounds_rs() {
    let sinks = get_active_sinks().lock().unwrap();
    for s in sinks.iter() { s.stop(); }
    get_inject_buffer().lock().unwrap().clear();
}

#[tauri::command]
fn start_mic_passthrough_rs(device_name: String) -> Result<(), String> {
    let my_id = PASSTHROUGH_ID.fetch_add(1, Ordering::SeqCst) + 1;
    if let Some(m) = MIC_STOP_TX.get() {
        if let Some(tx) = m.lock().unwrap().take() { let _ = tx.send(()); }
    }
    let (stop_tx, stop_rx) = std::sync::mpsc::channel::<()>();
    let (ready_tx, ready_rx) = std::sync::mpsc::channel::<Result<(), String>>();
    thread::spawn(move || run_mic_passthrough(device_name, stop_rx, my_id, ready_tx));
    *MIC_STOP_TX.get_or_init(|| Mutex::new(None)).lock().unwrap() = Some(stop_tx);
    ready_rx.recv_timeout(Duration::from_secs(5))
        .unwrap_or(Err("Mic passthrough timed out while opening audio devices".to_string()))
}

fn run_mic_passthrough(
    device_name: String,
    stop_rx: std::sync::mpsc::Receiver<()>,
    my_id: u64,
    ready_tx: std::sync::mpsc::Sender<Result<(), String>>,
) {
    use cpal::traits::StreamTrait;

    let result: Result<(cpal::Stream, cpal::Stream), String> = (|| {
        let host = cpal::default_host();
        let in_dev = host.default_input_device().ok_or("No input device")?;
        let out_dev = get_output_device(&device_name).ok_or("No output device")?;

        let in_cfg = in_dev.default_input_config().map_err(|e| e.to_string())?;
        let in_channels = in_cfg.channels() as usize;
        let in_stream_cfg: cpal::StreamConfig = in_cfg.clone().into();

        let buffer = Arc::new(Mutex::new(VecDeque::<f32>::with_capacity(8192)));
        let buf_w = Arc::clone(&buffer);
        let buf_r = Arc::clone(&buffer);

        let in_stream = match in_cfg.sample_format() {
            cpal::SampleFormat::F32 => in_dev.build_input_stream(
                &in_stream_cfg,
                move |data: &[f32], _| {
                    let mut b = buf_w.lock().unwrap();
                    for frame in data.chunks(in_channels) {
                        let mono = frame.iter().sum::<f32>() / in_channels as f32;
                        b.push_back(mono);
                    }
                },
                |e| eprintln!("Input error: {e}"), None,
            ).map_err(|e| e.to_string())?,
            cpal::SampleFormat::I16 => in_dev.build_input_stream(
                &in_stream_cfg,
                move |data: &[i16], _| {
                    let mut b = buf_w.lock().unwrap();
                    for frame in data.chunks(in_channels) {
                        let mono = frame.iter().map(|&s| s as f32 / 32768.0).sum::<f32>() / in_channels as f32;
                        b.push_back(mono);
                    }
                },
                |e| eprintln!("Input error: {e}"), None,
            ).map_err(|e| e.to_string())?,
            _ => return Err("Unsupported mic sample format".to_string()),
        };

        let out_cfg = out_dev.default_output_config().map_err(|e| e.to_string())?;
        let out_channels = out_cfg.channels() as usize;
        let out_sample_rate = out_cfg.sample_rate().0;
        let out_stream_cfg: cpal::StreamConfig = out_cfg.into();

        *get_passthrough_fmt().lock().unwrap() = Some((out_sample_rate, out_channels as u16));

        let out_stream = out_dev.build_output_stream::<f32, _, _>(
            &out_stream_cfg,
            move |data: &mut [f32], _| {
                let mut mic = buf_r.lock().unwrap();
                let mut inj = get_inject_buffer().lock().unwrap();
                for frame in data.chunks_mut(out_channels) {
                    let mic_s = mic.pop_front().unwrap_or(0.0);
                    let inj_s = inj.pop_front().unwrap_or(0.0);
                    let mixed = (mic_s + inj_s).clamp(-1.0, 1.0);
                    for s in frame.iter_mut() { *s = mixed; }
                }
            },
            |e| eprintln!("Output error: {e}"), None,
        ).map_err(|e| {
            if PASSTHROUGH_ID.load(Ordering::SeqCst) == my_id {
                *get_passthrough_fmt().lock().unwrap() = None;
            }
            e.to_string()
        })?;

        in_stream.play().map_err(|e| e.to_string())?;
        out_stream.play().map_err(|e| e.to_string())?;

        Ok((in_stream, out_stream))
    })();

    match result {
        Err(e) => {
            if PASSTHROUGH_ID.load(Ordering::SeqCst) == my_id {
                *get_passthrough_fmt().lock().unwrap() = None;
            }
            let _ = ready_tx.send(Err(e));
        }
        Ok((in_stream, out_stream)) => {
            let _ = ready_tx.send(Ok(()));
            stop_rx.recv().ok();
            drop(in_stream);
            drop(out_stream);
            if PASSTHROUGH_ID.load(Ordering::SeqCst) == my_id {
                *get_passthrough_fmt().lock().unwrap() = None;
                get_inject_buffer().lock().unwrap().clear();
            }
        }
    }
}

#[tauri::command]
fn stop_mic_passthrough_rs() {
    if let Some(m) = MIC_STOP_TX.get() {
        if let Some(tx) = m.lock().unwrap().take() { let _ = tx.send(()); }
    }
}

// ── End audio backend ──────────────────────────────────────────────────────

// ── Sound injection into mic stream ───────────────────────────────────────

#[tauri::command]
fn inject_sound_rs(path: String, volume: f32) -> Result<(), String> {
    let bytes = std::fs::read(&path).map_err(|e| e.to_string())?;
    let fmt = *get_passthrough_fmt().lock().unwrap();
    let (target_rate, _) = fmt.ok_or_else(|| "Mic passthrough is not active".to_string())?;
    let cursor = std::io::Cursor::new(bytes);
    let decoder = Decoder::new(BufReader::new(cursor)).map_err(|e| e.to_string())?;
    let src_channels = (decoder.channels() as usize).max(1);
    let src_rate = decoder.sample_rate();

    // Collect all interleaved samples then extract left channel → mono
    let all: Vec<f32> = decoder.convert_samples::<f32>().collect();
    let mono_src: Vec<f32> = if src_channels == 1 {
        all
    } else {
        all.chunks(src_channels).map(|f| f[0]).collect()
    };

    if src_rate == 0 {
        return Err("Sound file has invalid sample rate (0)".to_string());
    }

    // Linear-interpolation resample to target_rate
    let mono: Vec<f32> = if src_rate == target_rate {
        mono_src.into_iter().map(|s| s * volume).collect()
    } else {
        let ratio = target_rate as f64 / src_rate as f64;
        let out_len = ((mono_src.len() as f64) * ratio).ceil() as usize;
        (0..out_len).map(|i| {
            let pos = i as f64 / ratio;
            let idx = pos as usize;
            let frac = (pos - idx as f64) as f32;
            let s0 = mono_src.get(idx).copied().unwrap_or(0.0);
            let s1 = mono_src.get(idx + 1).copied().unwrap_or(0.0);
            (s0 * (1.0 - frac) + s1 * frac) * volume
        }).collect()
    };

    if mono.is_empty() {
        return Err(format!("Sound file produced 0 samples (src_channels={src_channels}, src_rate={src_rate})"));
    }
    get_inject_buffer().lock().unwrap().extend(mono);
    Ok(())
}

#[tauri::command]
fn inject_beep_rs(volume: f32) -> Result<(), String> {
    let fmt = *get_passthrough_fmt().lock().unwrap();
    let (target_rate, _) = fmt.ok_or_else(|| "Mic passthrough is not active".to_string())?;
    let samples: Vec<f32> = generate_beep(target_rate, 1).map(|s| s * volume).collect();
    get_inject_buffer().lock().unwrap().extend(samples);
    Ok(())
}

// ── End sound injection ────────────────────────────────────────────────────

// ── VB-Cable driver management ─────────────────────────────────────────────

#[tauri::command]
fn check_vbcable_rs() -> bool {
    let host = cpal::default_host();
    host.output_devices()
        .map(|devs| devs.filter_map(|d| d.name().ok()).any(|n| n.contains("CABLE")))
        .unwrap_or(false)
}

#[tauri::command]
fn install_vbcable_rs(app: tauri::AppHandle) -> Result<(), String> {
    use tauri::Manager;
    let installer = app.path().resource_dir()
        .map_err(|e| e.to_string())?
        .join("VBCABLE_Setup_x64.exe");

    if !installer.exists() {
        return Err("Installer not found in app resources".to_string());
    }

    let installer_str = installer.to_str()
        .ok_or("Installer path contains non-UTF-8 characters")?
        .replace('\'', "''");
    let script = format!(
        "try {{ $p = Start-Process -FilePath '{}' -ArgumentList '/S' -Verb RunAs -PassThru -Wait; exit $p.ExitCode }} catch {{ exit 1 }}",
        installer_str
    );

    let status = std::process::Command::new("powershell.exe")
        .args(["-NoProfile", "-NonInteractive", "-Command", &script])
        .status()
        .map_err(|e| e.to_string())?;

    if status.success() {
        Ok(())
    } else {
        Err("Installation cancelled or failed".to_string())
    }
}

// ── End VB-Cable driver management ─────────────────────────────────────────

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .plugin(tauri_plugin_autostart::init(tauri_plugin_autostart::MacosLauncher::LaunchAgent, Some(vec!["--minimized"])))
        .setup(|app| {
            start_hotkey_listener(app.handle().clone());
            
            use tauri::menu::{Menu, MenuItem};
            use tauri::tray::{TrayIconBuilder, MouseButton, MouseButtonState, TrayIconEvent};
            use tauri::Manager;

            let quit_i = MenuItem::with_id(app, "quit", "Exit", true, None::<&str>)?;
            let menu = Menu::with_items(app, &[&quit_i])?;

            let _tray = TrayIconBuilder::new()
                .icon(app.default_window_icon().unwrap().clone())
                .menu(&menu)
                .on_menu_event(|app, event| {
                    if event.id.as_ref() == "quit" {
                        app.exit(0);
                    }
                })
                .on_tray_icon_event(|tray, event| {
                    if let TrayIconEvent::Click { button, button_state, .. } = event {
                        if button == MouseButton::Left && button_state == MouseButtonState::Up {
                            if let Some(window) = tray.app_handle().get_webview_window("main") {
                                let _ = window.show();
                                let _ = window.set_focus();
                            }
                        }
                    }
                })
                .build(app)?;

            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            execute_program,
            exit_app,
            resize_window,
            load_audio_file,
            select_audio_file,
            set_window_focusable,
            set_always_on_top,
            update_hotkeys,
            list_audio_output_devices_rs,
            play_beep_rs,
            play_sound_rs,
            stop_all_sounds_rs,
            start_mic_passthrough_rs,
            stop_mic_passthrough_rs,
            check_vbcable_rs,
            install_vbcable_rs,
            inject_sound_rs,
            inject_beep_rs
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
