//! Puts Minuet beside the call when notes start from a meeting card: a narrow column on the right of the screen
//! the call is on, so the call keeps most of the screen and the notes stay visible. Undo puts the window back.

use std::sync::Mutex;
use tauri::{AppHandle, Manager, PhysicalPosition, PhysicalSize, Runtime};

static PREVIOUS: Mutex<Option<(PhysicalPosition<i32>, PhysicalSize<u32>, bool)>> = Mutex::new(None);

/// The docked column: about a third of the work area, between 420 and 560 logical pixels wide.
pub fn column(area_x: i32, area_y: i32, area_w: u32, area_h: u32, scale: f64) -> (i32, i32, u32, u32) {
    let logical_w = (area_w as f64 / scale * 0.32).clamp(420.0, 560.0);
    let w = ((logical_w * scale).round() as u32).min(area_w);
    (area_x + area_w as i32 - w as i32, area_y, w, area_h)
}

#[tauri::command]
pub async fn window_dock_beside_call<R: Runtime>(app: AppHandle<R>) -> Result<bool, String> {
    let window = app.get_webview_window("main").ok_or("No main window")?;
    let monitor = window
        .current_monitor()
        .ok()
        .flatten()
        .or_else(|| app.primary_monitor().ok().flatten())
        .ok_or("No screen found")?;
    let area = monitor.work_area();
    let maximized = window.is_maximized().unwrap_or(false);
    if let (Ok(pos), Ok(size)) = (window.outer_position(), window.outer_size()) {
        *PREVIOUS.lock().unwrap_or_else(|p| p.into_inner()) = Some((pos, size, maximized));
    }
    if maximized {
        let _ = window.unmaximize();
    }
    let (x, y, w, h) = column(area.position.x, area.position.y, area.size.width, area.size.height, monitor.scale_factor());
    window.set_size(PhysicalSize::new(w, h)).map_err(|e| e.to_string())?;
    window.set_position(PhysicalPosition::new(x, y)).map_err(|e| e.to_string())?;
    let _ = window.unminimize();
    let _ = window.show();
    Ok(true)
}

#[tauri::command]
pub async fn window_undock<R: Runtime>(app: AppHandle<R>) -> Result<(), String> {
    let window = app.get_webview_window("main").ok_or("No main window")?;
    let Some((pos, size, maximized)) = PREVIOUS.lock().unwrap_or_else(|p| p.into_inner()).take() else { return Ok(()) };
    window.set_size(size).map_err(|e| e.to_string())?;
    window.set_position(pos).map_err(|e| e.to_string())?;
    if maximized {
        let _ = window.maximize();
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::column;

    #[test]
    fn the_column_hugs_the_right_edge_and_stays_readable() {
        // 1920x1040 work area at 100%: a third is 614, capped at 560.
        assert_eq!(column(0, 0, 1920, 1040, 1.0), (1360, 0, 560, 1040));
        // 1280 wide at 150% (853 logical): a third is 273, raised to 420 logical = 630 physical.
        assert_eq!(column(0, 0, 1280, 800, 1.5), (650, 0, 630, 800));
        // A second screen to the right keeps its own offset.
        assert_eq!(column(1920, 0, 1920, 1040, 1.0).0, 3280);
    }
}
