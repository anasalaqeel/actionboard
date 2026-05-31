// Learn more about Tauri commands at https://tauri.app/develop/calling-rust/
#[tauri::command]
fn greet(name: &str) -> String {
    format!("Hello, {}! You've been greeted from Rust!", name)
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
        .invoke_handler(tauri::generate_handler![execute_program, exit_app, resize_window, load_audio_file, select_audio_file])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}
