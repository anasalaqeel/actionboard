use std::sync::{Mutex, OnceLock};
use std::thread;
use std::time::Duration;
use tauri::Emitter;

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

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            start_hotkey_listener(app.handle().clone());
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
            update_hotkeys
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
