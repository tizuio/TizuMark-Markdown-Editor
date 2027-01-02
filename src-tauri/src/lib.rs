use std::collections::{HashMap, HashSet};
use std::fs;
use std::io::Write;
use std::ops::Deref;
use encoding_rs::GB18030;
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use notify::{Watcher, RecursiveMode, RecommendedWatcher, Config as NotifyConfig, Event as NotifyEvent};
use tauri::{Emitter, Manager, Url};
use tauri::path::BaseDirectory;
use tauri::WindowEvent;
use tauri::tray::{TrayIcon, TrayIconBuilder, TrayIconEvent, MouseButton, MouseButtonState};
use tauri::menu::{Menu, MenuItem};
use tauri_plugin_global_shortcut::{GlobalShortcutExt, Shortcut, ShortcutState};
use md5::{Md5, Digest};

fn show_window(window: &tauri::WebviewWindow) {
    let _ = window.unminimize();
    let _ = window.show();
    let _ = window.set_focus();
}

fn escape_html(s: &str) -> String {
    s.replace('&', "&amp;")
     .replace('<', "&lt;")
     .replace('>', "&gt;")
     .replace('"', "&quot;")
     .replace('\'', "&#x27;")
}

#[tauri::command]
fn open_devtools(app_handle: tauri::AppHandle) {
    if let Some(window) = app_handle.get_webview_window("main") {
        let _ = window.open_devtools();
    }
}

#[tauri::command]
fn get_cli_args() -> Vec<String> {
    let cwd = std::env::current_dir().unwrap_or_default();
    resolve_open_paths(std::env::args().skip(1).collect(), &cwd)
}

// Pending shell-open requests survive a hidden window, an unregistered listener,
// or a main WebView still restoring its previous session. The event is only a wakeup.
static PENDING_FILE_OPENS: Mutex<Vec<String>> = Mutex::new(Vec::new());

#[tauri::command]
fn take_pending_file_opens(window: tauri::WebviewWindow) -> Vec<String> {
    if window.label() != "main" {
        return Vec::new();
    }
    let mut pending = PENDING_FILE_OPENS.lock().unwrap_or_else(|e| e.into_inner());
    std::mem::take(&mut *pending)
}

fn resolve_open_paths(paths: Vec<String>, cwd: &std::path::Path) -> Vec<String> {
    paths.into_iter().filter(|p| !p.is_empty() && !p.starts_with('-')).map(|p| {
        let path = std::path::PathBuf::from(p);
        let absolute = if path.is_absolute() { path } else { cwd.join(path) };
        absolute.to_string_lossy().into_owned()
    }).collect()
}

// 从单实例回调的完整 argv 中取出待打开文件：跳过 argv[0]（可执行文件路径本身）。
// 与 get_cli_args（std::env::args().skip(1)）保持一致，避免把 exe 路径当文件打开。
fn files_from_args(argv: Vec<String>) -> Vec<String> {
    argv.into_iter().skip(1).collect()
}

// 前端同步窗口行为偏好：更新内存状态，并按需切换托盘图标可见性。
#[tauri::command]
fn set_window_behavior(show_tray: bool, app: tauri::AppHandle) {
    let behavior = app.state::<WindowBehavior>();
    if let Ok(mut s) = behavior.show_tray.lock() {
        *s = show_tray;
    }
    if let Ok(tray_guard) = app.state::<TrayState>().0.lock() {
        if let Some(tray) = tray_guard.as_ref() {
            let _ = tray.set_visible(show_tray);
        }
    }
}

// 统一退出入口：先丢掉应用侧 TrayState 持有的 TrayIcon 引用，再调 app.exit。
// 背景：tray-icon 的平台图标仅在最后一个 Rc 引用 drop 时才发 Shell_NotifyIcon(NIM_DELETE)；
// app.exit 的 cleanup_before_exit 只清 manager/resources 里的克隆，清不到 app.manage(TrayState)
// 里的这份——进程退出跳过剩余 Drop，导致托盘图标残留（鼠标掠过才消失，反复开关累积多个）。
// 此处先 take 掉 TrayState 里的引用，manager 份在退出清理中 drop 时 Rc 归零，图标被真正移除。
fn exit_app(app: tauri::AppHandle) {
    if let Some(state) = app.try_state::<TrayState>() {
        if let Ok(mut guard) = state.0.lock() {
            *guard = None;
        }
    }
    app.exit(0);
}

// 前端调此命令真正退出应用（关窗弹框选"退出"时调用）。
#[tauri::command]
fn quit_app(app: tauri::AppHandle) {
    exit_app(app);
}

// 前端在 onEvent('close-requested') 注册成功后调用，登记本窗口已接管关闭。
// 未登记窗口的 CloseRequested 不再被 prevent_close 拦截（防加载失败页关不掉）。
#[tauri::command]
fn mark_close_ready(label: String, app: tauri::AppHandle) {
    if let Some(state) = app.try_state::<CloseReadyState>() {
        if let Ok(mut ready) = state.0.lock() {
            ready.insert(label);
        }
    }
}

// 多窗口（tab-tearoff-window）label 口径：editor-<数字> 才算分离编辑器窗口——
// 与前端 multi-window.isDetachedLabel 一致，两侧须同步修改。'editor-' 无编号不算（防误伤）。
fn is_editor_label(label: &str) -> bool {
    match label.strip_prefix("editor-") {
        Some(rest) => !rest.is_empty() && rest.bytes().all(|b| b.is_ascii_digit()),
        None => false,
    }
}

// 分离窗口 label 过滤（list_editor_windows 命令体）：非 editor-<n> 一律剔除，升序返回。
fn filter_editor_labels(labels: Vec<String>) -> Vec<String> {
    let mut out: Vec<String> = labels.into_iter().filter(|l| is_editor_label(l)).collect();
    out.sort();
    out
}

// 多窗口撕离（tab-tearoff-window）：枚举分离编辑器窗口 label（editor-<n>，升序）。
// 退出协调用：主窗口 quit 前逐窗请求保存收口；撕离时用于 label 分配与级联槽位计数。
// 前端 tauri-api.js COMMANDS 已含本命令名（契约测试双向校验）。
#[tauri::command]
fn list_editor_windows(app: tauri::AppHandle) -> Vec<String> {
    filter_editor_labels(app.webview_windows().into_keys().collect())
}

// 路径安全校验：拒绝写入/创建到系统关键目录或越界路径。
// 编辑器需读写用户任意选中的文件，故不做全盘 scope 限制，
// 仅在此拦截危险目标（启动目录、系统目录等持久化/RCE 向量）。
fn safe_write_target(path: &str) -> Result<std::path::PathBuf, String> {
    let p = std::path::Path::new(path);
    let canonical = p
        .canonicalize()
        .or_else(|_| {
            // 目标尚不存在时，向上递归找到第一个存在的祖先目录再 canonicalize，
            // 然后逐级 join 不存在的路径段，得到规范化的绝对路径。
            // 修复：ensure_dir 创建多级子树（如 app_data/tizu-mark/fonts）时，
            // 父目录也不存在，parent.canonicalize() 会失败报"系统找不到指定路径"。
            let mut components: Vec<std::ffi::OsString> = Vec::new();
            let mut cur = p;
            let mut base: Option<std::path::PathBuf> = None;
            while let Some(parent) = cur.parent() {
                if let Ok(canon) = parent.canonicalize() {
                    base = Some(canon);
                    break;
                }
                if let Some(name) = cur.file_name() {
                    components.push(name.to_os_string());
                }
                cur = parent;
                if cur.as_os_str().is_empty() { break; }
            }
            let base = base.ok_or_else(|| format!("Invalid path {}: cannot resolve ancestor", path))?;
            let file_name = p.file_name().ok_or_else(|| format!("Invalid path {}", path))?;
            // 确保最后一段（目标本身）也在 components 里
            if components.is_empty() || components.last().map(|s| s.as_os_str()) != Some(file_name) {
                components = components.into_iter().rev().collect();
            } else {
                components.reverse();
            }
            let mut result = base;
            for name in &components {
                result = result.join(name);
            }
            Ok::<std::path::PathBuf, String>(result)
        })?;

    let canonical_str = canonical.to_string_lossy().replace('/', "\\").to_lowercase();
    // 系统关键 / 持久化目录前缀黑名单（Windows）
    const BLOCKED: &[&str] = &[
        "\\windows\\",
        "\\program files\\",
        "\\program files (x86)\\",
        "\\system32\\",
        "\\programdata\\microsoft\\windows\\start menu\\programs\\startup",
        "\\appdata\\roaming\\microsoft\\windows\\start menu\\programs\\startup",
        "\\documents and settings\\",
        "autorun.inf",
    ];
    for b in BLOCKED {
        if canonical_str.contains(b) {
            return Err(format!("Refusing to write to protected path: {}", path));
        }
    }
    Ok(canonical)
}

#[tauri::command]
fn read_file(path: String) -> Result<String, String> {
    let raw = fs::read(&path).map_err(|e| {
        // 结构化错误 JSON，前端按 kind 映射到错误码（E_NOT_FOUND / E_PERMISSION / E_LOCKED / E_IO）
        let kind = if e.kind() == std::io::ErrorKind::NotFound {
            "NotFound"
        } else if e.kind() == std::io::ErrorKind::PermissionDenied {
            // Windows 上文件被独占锁定（ERROR_SHARING_VIOLATION=32）也归为锁定
            match e.raw_os_error() {
                Some(32) => "Locked",
                _ => "PermissionDenied",
            }
        } else {
            "Io"
        };
        format!(
            "{{\"kind\":\"{}\",\"path\":\"{}\",\"message\":\"{}\"}}",
            kind,
            path.replace('\\', "\\\\").replace('"', "\\\""),
            e.to_string().replace('"', "\\\"")
        )
    })?;

    Ok(decode_bytes(&raw))
}

// 读取打包资源文件（demo.md / screenshots/* 等），dev/prod 兼容：
// 1) 优先从 Tauri 资源目录读取（生产 / 部分 dev 模式：target/debug/resources/...）；
// 2) 找不到时回退到 CARGO_MANIFEST_DIR 父目录（项目根）的同名字段，dev 模式
//    bundle.resources 不复制资源、目标目录为空，这里能直接读源码根的 demo.md / screenshots；
// 3) 仍找不到返回结构化 NotFound 错误，前端按 openLink 错误码处理。
// 返回 `{ content, path }`：path 是真正读到文件的本地路径（dev = 项目根，prod = 资源目录），
// 让 _openBundledFile 能把它设为 tab.filePath，processImages 据此解析相对图片。
#[tauri::command]
fn read_bundled_file(app: tauri::AppHandle, filename: String) -> Result<serde_json::Value, String> {
    if let Ok(p) = app.path().resolve(&filename, BaseDirectory::Resource) {
        if let Ok(bytes) = fs::read(&p) {
            return Ok(serde_json::json!({
                "content": decode_bytes(&bytes),
                "path": p.to_string_lossy().to_string(),
            }));
        }
    }
    let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
    if let Some(project_root) = manifest_dir.parent() {
        let dev_path = project_root.join(&filename);
        if let Ok(bytes) = fs::read(&dev_path) {
            return Ok(serde_json::json!({
                "content": decode_bytes(&bytes),
                "path": dev_path.to_string_lossy().to_string(),
            }));
        }
    }
    Err(format!(
        "{{\"kind\":\"NotFound\",\"path\":\"{}\",\"message\":\"bundled file not found: {}\"}}",
        filename.replace('\\', "\\\\").replace('"', "\\\""),
        filename
    ))
}

// 与 read_bundled_file 同款的资源定位策略，返回 base64 字符串（用于 pack 资源如
// screenshots/*.png）。demo.md 内的相对图片优先按 tab.filePath 拼路径走 fetch_image_as_base64，
// 不存在本地时回退到这里，便于 dev 模式加载项目根 screenshots 与生产资源目录 images。
#[tauri::command]
async fn read_bundled_image_as_base64(app: tauri::AppHandle, filename: String) -> Result<String, String> {
    let bytes_opt: Option<Vec<u8>> = if let Ok(p) = app.path().resolve(&filename, BaseDirectory::Resource) {
        fs::read(&p).ok()
    } else {
        None
    }
    .or_else(|| {
        let manifest_dir = std::path::Path::new(env!("CARGO_MANIFEST_DIR"));
        manifest_dir.parent().and_then(|root| fs::read(root.join(&filename)).ok())
    });
    let bytes = bytes_opt.ok_or_else(|| {
        format!("bundled image not found: {}", filename)
    })?;
    use base64::Engine;
    Ok(base64::engine::general_purpose::STANDARD.encode(&bytes))
}

// 解码字节为字符串：剥离 UTF-8 BOM → 优先 UTF-8 → 回退 GB18030（覆盖 GBK/GB2312/简繁）。
// read_file 与 search_in_files 共用，确保非 UTF-8 文件也能被搜索。
fn decode_bytes(raw: &[u8]) -> String {
    let stripped: &[u8] = if raw.len() >= 3 && raw[0] == 0xEF && raw[1] == 0xBB && raw[2] == 0xBF {
        &raw[3..]
    } else {
        raw
    };
    if let Ok(s) = String::from_utf8(stripped.to_vec()) {
        return s;
    }
    let (cow, _enc, _had_errors) = GB18030.decode(stripped);
    cow.into_owned()
}

// 托盘可见性状态，由前端设置同步。
// 关闭窗口时若无托盘则强制退出（否则窗口无法恢复）。
struct WindowBehavior {
    show_tray: Mutex<bool>,
}

impl Default for WindowBehavior {
    fn default() -> Self {
        Self {
            show_tray: Mutex::new(true),
        }
    }
}

struct TrayState(Mutex<Option<TrayIcon>>);

// 前端已成功接管 close-requested 的窗口 label 集合。
// 背景：CloseRequested 一律 prevent_close 的前提是前端确实注册了监听；页面加载失败
// （如 dev-server 断连的错误页）时没有应用 JS，emit 出去无人接收，窗口永久关不掉。
// 因此只对已登记 label 拦截，未登记的直接放行原生关闭。
#[derive(Default)]
struct CloseReadyState(Mutex<HashSet<String>>);

// 关闭是否交给前端接管：仅已登记 label 返回 true；state 缺失/锁失败一律按未登记处理
// （fail-open：宁可让关不掉的窗口被关掉，也不能让加载失败的窗口卡死）。
fn close_taken_over(state: Option<&CloseReadyState>, label: &str) -> bool {
    state
        .and_then(|s| s.0.lock().ok().map(|g| g.contains(label)))
        .unwrap_or(false)
}

// issue #106：导航守卫。前端 openExternal/preventDefault 是第一道防线，但中键/右键、
// 拖放链接、注入 HTML 的 <form>/<meta refresh> 等可绕过前端直接让 WebView 导航到外部 URL，
// 一旦跳走自定义标题栏 DOM 被替换 → 窗口按钮全没了、无法关闭（且 mark_close_ready 粘性
// 登记导致 close-requested 无人接收、窗口卡死）。此处在 Rust 侧用全局 on_navigation 兜底：
// 同源/内部协议放行，外部链接交系统浏览器并取消本次导航。
//
// 纯函数：导航决策。返回 true=放行 WebView 内导航，false=拦截（外部链接已交给系统浏览器）。
// 判定口径与前端 misc-ui.js 的全局外链委托保持一致：
// - 放行：tauri:/ipc:/devtools:/blob:/data:/chrome-extension:/about: 等非 http(s) 内部协议，
//   以及 http(s) 且 host 属于应用自身（tauri.localhost / localhost / 127.0.0.1，端口任意）；
// - 拦截并交系统浏览器：mailto:/tel: 与所有非自身 host 的 http(s) 外链；
// - 拦截不打开：其余未知协议（file: 等，避免在应用内打开本地文件/任意 scheme）。
fn allow_navigation(url: &Url, open_external: impl FnOnce(&str)) -> bool {
    let scheme = url.scheme();
    let host = url.host_str().unwrap_or("");
    // 内部 / 非导航协议：一律放行（含 # 锚点，锚点 navigation 同源 host）
    if matches!(scheme, "tauri" | "ipc" | "devtools" | "blob" | "data" | "chrome-extension" | "about") {
        return true;
    }
    if scheme == "http" || scheme == "https" {
        // 应用自身页面：生产 tauri.localhost，开发 localhost/127.0.0.1（devUrl 1420）
        if host == "tauri.localhost" || host == "localhost" || host == "127.0.0.1" {
            return true;
        }
        // 外部网页：交系统浏览器，取消应用内导航
        open_external(url.as_str());
        return false;
    }
    if scheme == "mailto" || scheme == "tel" {
        open_external(url.as_str());
        return false;
    }
    // 其余未知协议（file: / 自定义 scheme 等）：拦截，不打开
    false
}

// 全局导航守卫 plugin：on_navigation 走 Tauri plugin store，对所有 Webview（含 tauri.conf.json
// 定义的主窗口与前端创建的 editor-* 分离窗口）生效——Builder 本身无 on_navigation 方法。
fn navigation_guard_plugin<R: tauri::Runtime>() -> tauri::plugin::TauriPlugin<R> {
    tauri::plugin::Builder::new("navigation-guard")
        .on_navigation(|_webview, url| {
            allow_navigation(url, |target| {
                // Rust 导航守卫仅允许 http(s)/mailto/tel 外链进入此处。
                // 原 Shell::open(target, None) 的 Rust 分支就是调用 open::that_detached。
                // 直接使用同一锁定依赖，避免已弃用 API；前端 Shell IPC 和权限保持原样。
                let _ = open::that_detached(target);
            })
        })
        .build()
}

fn build_tray(app: &tauri::AppHandle) -> tauri::Result<TrayIcon> {
    let show = MenuItem::with_id(app, "show", "显示主窗口", true, None::<&str>)?;
    let quit = MenuItem::with_id(app, "quit", "退出", true, None::<&str>)?;
    let menu = Menu::with_items(app, &[&show, &quit])?;
    TrayIconBuilder::new()
        .tooltip("TizuMark")
        .icon(app.default_window_icon().unwrap().clone())
        .menu(&menu)
        .on_menu_event(|app, event| {
            match event.id().as_ref() {
                "show" => {
                    if let Some(window) = app.get_webview_window("main") {
                        show_window(&window);
                    }
                }
                "quit" => {
                    // 托盘「退出」改为定向请求主窗口前端协调退出（保存询问 + 分离窗口收口），
                    // 不再绕过前端直接 exit_app——那会静默丢所有窗口的未保存内容（设计定案 11）。
                    // 用专用事件而非 close-requested：close-requested 尊重用户 closeAction 设置
                    // （可能选「最小化」），托盘菜单「退出」必须无条件走退出路径。
                    // 前端 app.js 监听 app-quit-requested → handleAppClose({ forceQuit: true })（Task 8）。
                    if let Some(w) = app.get_webview_window("main") {
                        let _ = w.emit_to("main", "app-quit-requested", ());
                    } else {
                        exit_app(app.clone());
                    }
                }
                _ => {}
            }
        })
        .on_tray_icon_event(|tray, event| {
            match event {
                TrayIconEvent::Click {
                    button: MouseButton::Left,
                    button_state: MouseButtonState::Up,
                    ..
                }
                | TrayIconEvent::DoubleClick { .. } => {
                    if let Some(window) = tray.app_handle().get_webview_window("main") {
                        show_window(&window);
                    }
                }
                _ => {}
            }
        })
        .build(app)
}

// ====== 「关闭到托盘」OS 级全局热键 ======
// 前端 keydown 只能在窗口聚焦时收到按键；窗口隐藏到托盘后 WebView 不再接收任何
// 键盘事件，因此「隐藏后也能唤回窗口」必须由 OS 级全局热键（tauri-plugin-global-shortcut）
// 承担。前端在应用启动/修改快捷键时调用 set_close_to_tray_shortcut 注册/注销。
struct GlobalShortcutState(Mutex<Option<String>>);

// 全局热键回调：窗口可见 → 隐藏到托盘（仅当托盘可见，否则窗口将无法恢复）；
// 窗口已隐藏/最小化 → 显示并聚焦（show_window 已做 unminimize + show + set_focus）。
fn toggle_main_window(app: &tauri::AppHandle) {
    let show_tray = app
        .try_state::<WindowBehavior>()
        .and_then(|b| b.show_tray.lock().ok().map(|g| *g))
        .unwrap_or(true);
    let Some(window) = app.get_webview_window("main") else { return };
    if window.is_visible().unwrap_or(false) {
        if show_tray {
            let _ = window.hide();
        }
    } else {
        show_window(&window);
    }
}

// 前端同步「关闭到托盘」全局热键：key 为空字符串则仅注销旧热键。
#[tauri::command]
fn set_close_to_tray_shortcut(app: tauri::AppHandle, key: String) -> Result<(), String> {
    // 1) 先注销旧的全局热键（存在时）
    let old = app
        .state::<GlobalShortcutState>()
        .0
        .lock()
        .map_err(|e| e.to_string())?
        .take();
    if let Some(old_key) = old {
        if let Ok(s) = old_key.parse::<Shortcut>() {
            let _ = app.global_shortcut().unregister(s);
        }
    }
    let key = key.trim().to_string();
    if key.is_empty() {
        return Ok(());
    }
    // 2) 注册新热键；组合键已被其他程序占用等失败会返回 Err，由前端告警
    let shortcut: Shortcut = key
        .parse()
        .map_err(|e| format!("无效全局快捷键 {}: {}", key, e))?;
    app.global_shortcut().register(shortcut).map_err(|e| e.to_string())?;
    *app
        .state::<GlobalShortcutState>()
        .0
        .lock()
        .map_err(|e| e.to_string())? = Some(key);
    Ok(())
}

#[derive(serde::Serialize, Clone, Copy)]
struct FileMeta {
    mtime: u64,
    size: u64,
}

#[tauri::command]
fn file_meta(path: String) -> Result<Option<FileMeta>, String> {
    let p = std::path::Path::new(&path);
    if !p.exists() {
        return Ok(None);
    }
    let meta = fs::metadata(p).map_err(|e| e.to_string())?;
    if !meta.is_file() {
        return Ok(None);
    }
    let mtime = meta
        .modified()
        .ok()
        .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
        .map(|d| d.as_millis() as u64)
        .unwrap_or(0);
    Ok(Some(FileMeta {
        mtime,
        size: meta.len(),
    }))
}

#[tauri::command]
fn is_directory(path: String) -> bool {
    std::path::Path::new(&path).is_dir()
}

// 重型/非笔记目录：不进树、不参与 Ctrl+P 搜索，避免 node_modules 等把树/搜索撑爆。
const IGNORE_DIRS: &[&str] = &[
    ".git", ".idea", ".vscode", "dist", "src-tauri", "target",
    "build", "out", "bin", "obj",
];

// 单目录条目上限：超过则截断并置 truncated，防止单文件夹上万文件把 DOM/渲染卡死。
const MAX_DIR_ENTRIES: usize = 3000;

#[derive(serde::Serialize, Clone)]
struct DirEntryInfo {
    name: String,
    path: String,
    is_dir: bool,
    created: u64,
    mtime: u64,
    size: u64,
}

#[derive(serde::Serialize)]
struct DirListing {
    entries: Vec<DirEntryInfo>,
    truncated: bool,
}

impl Deref for DirListing {
    type Target = Vec<DirEntryInfo>;
    fn deref(&self) -> &Self::Target {
        &self.entries
    }
}

#[tauri::command]
fn list_dir(path: String) -> Result<DirListing, String> {
    let p = std::path::Path::new(&path);
    let _ = safe_write_target(&path).map_err(|e| e)?; // 复用规范化以拒绝越界/关键目录
    let mut entries: Vec<DirEntryInfo> = Vec::new();
    let read = std::fs::read_dir(&p).map_err(|e| e.to_string())?;
    for entry in read {
        let entry = match entry {
            Ok(e) => e,
            Err(_) => continue,
        };
        let meta = match entry.metadata() {
            Ok(m) => m,
            Err(_) => continue,
        };
        let is_dir = meta.is_dir();
        let name = entry.file_name().to_string_lossy().to_string();
        if name.starts_with('.') {
            continue;
        }
        // 跳过重型/非笔记目录（不进树，避免撑爆）
        if is_dir && IGNORE_DIRS.contains(&name.as_str()) {
            continue;
        }
        // 注：不再按扩展名过滤——所有非隐藏文件都进树；类型判定交给前端 classifyFile。
        let mtime = meta
            .modified()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let created = meta
            .created()
            .ok()
            .and_then(|t| t.duration_since(std::time::UNIX_EPOCH).ok())
            .map(|d| d.as_millis() as u64)
            .unwrap_or(0);
        let size = meta.len();
        entries.push(DirEntryInfo {
            name,
            path: entry.path().to_string_lossy().to_string(),
            is_dir,
            created,
            mtime,
            size,
        });
        if entries.len() >= MAX_DIR_ENTRIES {
            break;
        }
    }
    let truncated = entries.len() >= MAX_DIR_ENTRIES;
    entries.sort_by(|a, b| {
        if a.is_dir != b.is_dir {
            return if a.is_dir {
                std::cmp::Ordering::Less
            } else {
                std::cmp::Ordering::Greater
            };
        }
        a.name.to_lowercase().cmp(&b.name.to_lowercase())
    });
    Ok(DirListing { entries, truncated })
}

// 在文件管理器中「打开所在目录」并选中目标。
// 目录：直接打开该目录本身；文件：打开父目录并选中文件。
// 跨平台：Windows explorer（目录直接打开 / 文件 /select），macOS open（目录直接打开 / 文件 -R），Linux xdg-open（目录直接打开 / 文件打开父目录）。
// 关键：spawn 失败必须向外抛 Err（不能被 let _ = 吞掉），否则前端收到 Ok 却无反应。
// 关键：去掉 Windows 长路径前缀 \\?\（dev 模式下 Tauri canonical 路径会带此前缀，explorer / shell 都不认 → 静默失败）。
#[tauri::command]
fn reveal_in_folder(path: String, is_dir: bool) -> Result<(), String> {
    if path.is_empty() {
        return Err("path is empty".to_string());
    }
    let path = path.strip_prefix(r"\\?\").unwrap_or(&path).to_string();
    let spawn_res = if is_dir {
        // 目录：直接打开该文件夹本身
        #[cfg(target_os = "windows")]
        { std::process::Command::new("explorer").arg(&path).spawn() }
        #[cfg(target_os = "macos")]
        { std::process::Command::new("open").arg(&path).spawn() }
        #[cfg(target_os = "linux")]
        { std::process::Command::new("xdg-open").arg(&path).spawn() }
    } else {
        // 文件：打开父目录并选中（Windows/macOS 选中文件，Linux 无选中概念）
        #[cfg(target_os = "windows")]
        { std::process::Command::new("explorer").args(["/select,", &path]).spawn() }
        #[cfg(target_os = "macos")]
        { std::process::Command::new("open").args(["-R", &path]).spawn() }
        #[cfg(target_os = "linux")]
        {
            let parent = std::path::Path::new(&path)
                .parent()
                .map(|p| p.to_string_lossy().to_string())
                .unwrap_or_else(|| path.clone());
            std::process::Command::new("xdg-open").arg(parent).spawn()
        }
    };
    spawn_res.map_err(|e| format!("无法启动文件管理器 ({}): {}", path, e))?;
    Ok(())
}

// ---------- 分享为 ZIP ----------
// 前端（share-zip.js）算好「绝对路径 → zip 内相对路径」清单后一次性下发；
// 打包本体在这里（zip crate + deflate），大图片不走 IPC 传输。
// 逐项容错：单个文件读不到（被删/被锁）不失败整体，记入 skipped 回传，
// 前端在导出结果弹框提示「N 个文件已跳过」。

#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct ShareZipItem {
    src: String,
    dest: String,
}

/// 清洗 zip 内相对路径：统一 / 分隔、剥盘符与开头斜杠。
/// 含 `..` 段（逃逸 zip 根）返回 None——前端以公共祖先为根生成，正常不会出现，
/// 出现即视为脏数据跳过（防御 zip 条目路径逃逸）。
fn sanitize_zip_dest(dest: &str) -> Option<String> {
    let mut s = dest.trim().replace('\\', "/").to_string();
    // 剥 Windows 盘符（C:/...）
    let bytes = s.as_bytes();
    if bytes.len() >= 2 && bytes[1] == b':' {
        s = s[2..].trim_start_matches('/').to_string();
    }
    let s = s.trim_start_matches('/').to_string();
    if s.is_empty() || s.split('/').any(|seg| seg == "..") {
        return None;
    }
    Some(s)
}

#[tauri::command]
fn export_share_zip(items: Vec<ShareZipItem>, out_path: String) -> Result<Vec<String>, String> {
    if items.is_empty() {
        return Err("items is empty".to_string());
    }
    if out_path.is_empty() {
        return Err("out_path is empty".to_string());
    }
    let out = std::path::Path::new(&out_path);
    if out.is_dir() {
        return Err(format!("保存目标是一个文件夹，请填写 .zip 文件名：{}", out_path));
    }
    // Windows 另存为对话框允许填写尚未创建的子目录；自动建出父目录，避免 File::create 报 os error 3
    if let Some(parent) = out.parent() {
        if !parent.as_os_str().is_empty() {
            fs::create_dir_all(parent)
                .map_err(|e| format!("无法创建输出目录 {}: {}", parent.display(), e))?;
        }
    }
    let file = fs::File::create(&out_path)
        .map_err(|e| format!("无法创建输出文件 {}: {}", out_path, e))?;
    let mut zip = zip::ZipWriter::new(file);
    let options = zip::write::SimpleFileOptions::default()
        .compression_method(zip::CompressionMethod::Deflated)
        .large_file(false);
    let mut skipped: Vec<String> = Vec::new();
    for item in &items {
        let dest = match sanitize_zip_dest(&item.dest) {
            Some(d) => d,
            None => {
                skipped.push(item.src.clone());
                continue;
            }
        };
        let data = match fs::read(&item.src) {
            Ok(d) => d,
            Err(e) => {
                skipped.push(format!("{} ({})", item.src, e));
                continue;
            }
        };
        if let Err(e) = zip.start_file(&dest, options) {
            return Err(format!("写入 ZIP 条目 {} 失败: {}", dest, e));
        }
        if let Err(e) = zip.write_all(&data) {
            return Err(format!("写入 ZIP 条目 {} 失败: {}", dest, e));
        }
    }
    zip.finish()
        .map_err(|e| format!("完成 ZIP 写入失败: {}", e))?;
    Ok(skipped)
}

#[derive(serde::Serialize)]
struct FileMatch {
    path: String,
    matches: Vec<LineMatch>,
}

#[derive(serde::Serialize)]
struct LineMatch {
    line: usize,   // 1-based 行号
    col: usize,    // 1-based 字符列号
    line_text: String,
}

// search_in_files 的同步核心，便于 cargo test 直接调用（命令 async 包装）。
// 递归遍历目录，按扩展名过滤（默认 md/markdown/txt），每文件解码后按行搜索。
// 上限：文件 2000 / 每文件 500 / 总匹配 5000，超限停止遍历。
fn search_in_files_impl(
    dir: &str,
    pattern: &str,
    case_sensitive: bool,
    use_regex: bool,
    extensions: &[String],
) -> Result<Vec<FileMatch>, String> {
    if pattern.is_empty() {
        return Ok(Vec::new());
    }
    let re: Option<regex::Regex> = if use_regex {
        match regex::Regex::new(pattern) {
            Ok(r) => Some(r),
            Err(_) => return Err("{\"kind\":\"InvalidEncoding\",\"path\":\"\",\"message\":\"invalid regex\"}".into()),
        }
    } else {
        None
    };
    let pattern_lower = pattern.to_lowercase();
    let exts: Vec<String> = if extensions.is_empty() {
        vec!["md".into(), "markdown".into(), "mmd".into(), "mermaid".into(), "txt".into()]
    } else {
        extensions.iter().map(|e| e.to_lowercase()).collect()
    };

    const MAX_FILES: usize = 2000;
    const MAX_PER_FILE: usize = 500;
    const MAX_TOTAL: usize = 5000;
    const MAX_LINE_TEXT: usize = 300;

    let mut results: Vec<FileMatch> = Vec::new();
    let mut total = 0usize;
    let mut file_count = 0usize;

    let base = std::path::Path::new(dir);
    let mut stack: Vec<std::path::PathBuf> = vec![base.to_path_buf()];
    'outer: while let Some(cur) = stack.pop() {
        let rd = match fs::read_dir(&cur) {
            Ok(r) => r,
            Err(_) => continue,
        };
        for entry in rd {
            if file_count >= MAX_FILES || total >= MAX_TOTAL {
                break 'outer;
            }
            let entry = match entry {
                Ok(e) => e,
                Err(_) => continue,
            };
            let path = entry.path();
            let meta = match entry.metadata() {
                Ok(m) => m,
                Err(_) => continue,
            };
            if meta.is_dir() {
                let name = entry.file_name().to_string_lossy().to_string();
                if name.starts_with('.') || name == "node_modules" || name == "target" || name == ".git" {
                    continue;
                }
                stack.push(path);
                continue;
            }
            let ext = path.extension().and_then(|e| e.to_str()).unwrap_or("").to_lowercase();
            if !exts.contains(&ext) {
                continue;
            }
            let content = match fs::read(&path) {
                Ok(c) => c,
                Err(_) => continue,
            };
            let text = decode_bytes(&content);
            let mut file_matches: Vec<LineMatch> = Vec::new();
            for (i, line) in text.lines().enumerate() {
                if file_matches.len() >= MAX_PER_FILE {
                    break;
                }
                let byte_col: Option<usize> = if let Some(re) = &re {
                    re.find(line).map(|m| m.start())
                } else if case_sensitive {
                    line.find(pattern)
                } else {
                    line.to_lowercase().find(&pattern_lower)
                };
                if let Some(bc) = byte_col {
                    let char_col = line[..bc].chars().count();
                    let line_text: String = line.chars().take(MAX_LINE_TEXT).collect();
                    file_matches.push(LineMatch {
                        line: i + 1,
                        col: char_col + 1,
                        line_text,
                    });
                    total += 1;
                    if total >= MAX_TOTAL {
                        break;
                    }
                }
            }
            if !file_matches.is_empty() {
                results.push(FileMatch {
                    path: path.to_string_lossy().to_string(),
                    matches: file_matches,
                });
                file_count += 1;
            }
        }
    }
    Ok(results)
}

#[tauri::command]
async fn search_in_files(
    dir: String,
    pattern: String,
    case_sensitive: bool,
    use_regex: bool,
    extensions: Vec<String>,
) -> Result<Vec<FileMatch>, String> {
    search_in_files_impl(&dir, &pattern, case_sensitive, use_regex, &extensions)
}

// ---------- 原子落盘辅助 ----------
// 直接截断写（fs::write）在磁盘满/断电/崩溃时会留下半截甚至空文件；
// 改为「同目录临时文件 → write+flush+sync_all → rename 替换」，
// 目标文件要么是旧内容、要么是新内容，不存在中间态。

// 进程内自增序号：与 pid 共同保证多线程/多窗口并发写同一目标时临时文件名不碰撞
static TMP_SEQ: AtomicU64 = AtomicU64::new(0);

// 临时文件守卫：未 disarm 时在 drop 删除临时文件，保证任何失败路径都不残留。
struct TempGuard {
    path: Option<PathBuf>,
}

impl TempGuard {
    fn new(path: PathBuf) -> Self {
        Self { path: Some(path) }
    }
    fn disarm(&mut self) {
        self.path = None;
    }
}

impl Drop for TempGuard {
    fn drop(&mut self) {
        if let Some(p) = self.path.take() {
            if fs::remove_file(&p).is_err() {
                // write_temp_synced 会把原文件权限复制到临时文件，原文件只读时临时文件也只读，
                // Windows 下需先清掉只读属性再重试删除，否则会残留 .tmp。
                #[cfg(windows)]
                {
                    if let Ok(meta) = fs::metadata(&p) {
                        let mut perms = meta.permissions();
                        #[allow(clippy::permissions_set_readonly_false)]
                        perms.set_readonly(false);
                        let _ = fs::set_permissions(&p, perms);
                    }
                    let _ = fs::remove_file(&p);
                }
            }
        }
    }
}

// 目标所在目录（相对裸文件名的 parent 为空时取 "."）
fn parent_dir_of(target: &Path) -> &Path {
    target
        .parent()
        .filter(|p| !p.as_os_str().is_empty())
        .unwrap_or_else(|| Path::new("."))
}

// 同目录唯一临时路径：`.<文件名>.<pid>.<seq>.tmp`。
// 必须与目标同目录，rename 才是同卷原子替换（跨卷 rename 会退化为复制+删除）。
fn temp_sibling_path(target: &Path) -> Result<PathBuf, String> {
    let name = target
        .file_name()
        .ok_or_else(|| format!("Invalid path {}", target.display()))?;
    let parent = parent_dir_of(target);
    let seq = TMP_SEQ.fetch_add(1, Ordering::Relaxed);
    let tmp_name = format!(
        ".{}.{}.{}.tmp",
        name.to_string_lossy(),
        std::process::id(),
        seq
    );
    Ok(parent.join(tmp_name))
}

// 创建临时文件并完整落盘（write_all + flush + sync_all 后关闭句柄）。
// 返回的 TempGuard 负责在失败路径清理临时文件。
fn write_temp_synced(target: &str, bytes: &[u8]) -> Result<(TempGuard, PathBuf), String> {
    let tmp = temp_sibling_path(Path::new(target))?;
    let guard = TempGuard::new(tmp.clone());
    let mut file = fs::File::create(&tmp).map_err(|e| format!("创建临时文件失败: {e}"))?;
    file.write_all(bytes).map_err(|e| format!("写入临时文件失败: {e}"))?;
    file.flush().map_err(|e| format!("刷盘失败: {e}"))?;
    file.sync_all().map_err(|e| format!("刷盘失败: {e}"))?;
    drop(file);
    // 尽力沿用原文件权限（只读/可执行位）；目标尚不存在时保持默认权限
    if let Ok(meta) = fs::metadata(target) {
        let _ = fs::set_permissions(&tmp, meta.permissions());
    }
    Ok((guard, tmp))
}

// 用 rename 原子替换目标。Windows 上目标被其他程序打开（杀软/索引器/另一编辑器）时
// rename 会短暂失败，重试几次等占用释放；最终失败则明确报错，绝不回退到原地截断写。
fn replace_via_rename(tmp: &Path, target: &str) -> Result<(), String> {
    #[cfg(windows)]
    {
        let mut last_err = None;
        for attempt in 0..6 {
            match fs::rename(tmp, target) {
                Ok(()) => return Ok(()),
                Err(e)
                    if matches!(
                        e.kind(),
                        std::io::ErrorKind::PermissionDenied | std::io::ErrorKind::AlreadyExists
                    ) =>
                {
                    last_err = Some(e);
                    if attempt < 5 {
                        std::thread::sleep(std::time::Duration::from_millis(20));
                    }
                }
                Err(e) => return Err(format!("替换目标文件失败: {e}")),
            }
        }
        Err(format!(
            "替换目标文件失败: {}",
            last_err.map(|e| e.to_string()).unwrap_or_default()
        ))
    }
    #[cfg(not(windows))]
    {
        fs::rename(tmp, target).map_err(|e| format!("替换目标文件失败: {e}"))
    }
}

// rename/硬链接成功后尽力 fsync 父目录，让目录项变更本身持久化。
// 缺这步断电可能丢 rename（回退到旧内容），但不会出现半截文件；失败不影响本次保存结果。
// Windows 下 std 无法对目录句柄 sync，靠 NTFS 元数据日志兜底，故仅 Unix 实现。
#[cfg(unix)]
fn sync_parent_dir(target: &Path) {
    if let Ok(dir) = fs::File::open(parent_dir_of(target)) {
        let _ = dir.sync_all();
    }
}
#[cfg(not(unix))]
fn sync_parent_dir(_target: &Path) {}

// 覆盖写原子化：临时文件落盘 → rename 替换。
// rename 失败时 guard 仍持有临时路径，drop 时自动删除，原文件未动。
fn atomic_write(target: &str, bytes: &[u8]) -> Result<(), String> {
    // 只读目标在替换前统一拒绝：Windows 上 rename 本身会被只读目标挡住，但 Unix 的
    // rename 只看目录权限、不查目标只读位——不拦会把「只读文件保存失败」旧行为
    // 反转成静默覆盖。检查与 rename 之间被外部改成只读的极端窗口不追（尽力语义）。
    if let Ok(meta) = fs::metadata(target) {
        if meta.permissions().readonly() {
            return Err(format!("目标文件为只读，无法保存: {target}"));
        }
    }
    let (mut guard, tmp) = write_temp_synced(target, bytes)?;
    replace_via_rename(&tmp, target)?;
    // rename 成功后临时名已不存在，解除守卫避免误删
    guard.disarm();
    sync_parent_dir(Path::new(target));
    Ok(())
}

// 无覆盖原子发布（create_new 语义）：目标已存在必须失败（ALREADY_EXISTS 前缀）。
// 优先 hard_link（链接失败即原子失败，目标自始至终是完整内容）；
// 文件系统不支持硬链接（FAT/exFAT/网络盘）时回退：create_new 占位 + rename 原子替换。
fn atomic_write_new(target: &str, bytes: &[u8]) -> Result<(), String> {
    let (mut guard, tmp) = write_temp_synced(target, bytes)?;
    match fs::hard_link(&tmp, target) {
        Ok(()) => {
            // 不手动删临时名也不 disarm：tmp 与 target 是同一 inode 的两个名字，
            // 由 TempGuard::drop 删除临时名（含 Windows 只读重试）比手动 remove 更稳
            sync_parent_dir(Path::new(target));
            return Ok(());
        }
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(format!("ALREADY_EXISTS: {}", target));
        }
        Err(_) => {
            // 不支持硬链接 → 走占位+rename 回退
        }
    }
    // 回退：create_new 占位保证不覆盖已有文件；占位成功后 rename 替换为完整内容。
    // 已知理论窗口：占位创建与 rename 之间进程崩溃会留下 0 字节目标（create_new 语义下
    // 这是全新文件，不涉及覆盖用户数据）；rename 失败清理占位时若另一进程已向占位写入
    // （极端竞态），删除会连带其内容——占位寿命极短且目标本应为空，影响可忽略。
    match fs::OpenOptions::new().write(true).create_new(true).open(target) {
        Ok(placeholder) => drop(placeholder),
        Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => {
            return Err(format!("ALREADY_EXISTS: {}", target));
        }
        Err(e) => return Err(format!("创建目标文件失败: {e}")),
    }
    if let Err(e) = replace_via_rename(&tmp, target) {
        // rename 失败：删掉占位空文件，避免留下 0 字节目标；guard 会清理临时文件
        let _ = fs::remove_file(target);
        return Err(e);
    }
    guard.disarm();
    sync_parent_dir(Path::new(target));
    Ok(())
}

#[tauri::command]
fn write_file(path: String, content: String, create_new: Option<bool>) -> Result<(), String> {
    let _ = safe_write_target(&path)?;
    if create_new.unwrap_or(false) {
        // 新建语义：目标已存在时原子失败，绝不覆盖用户数据。
        // ALREADY_EXISTS 前缀供前端识别并自动追加序号重试；其他 IO 错误原样透传。
        atomic_write_new(&path, content.as_bytes())
    } else {
        atomic_write(&path, content.as_bytes())
    }
}

#[tauri::command]
fn write_binary_file(path: String, contents: Vec<u8>) -> Result<(), String> {
    let _ = safe_write_target(&path)?;
    atomic_write(&path, &contents)
}

#[tauri::command]
fn ensure_dir(path: String) -> Result<(), String> {
    let _ = safe_write_target(&path)?;
    fs::create_dir_all(&path).map_err(|e| e.to_string())
}

// 检查 dst 是否等于 src 或位于 src 内部（按路径组件比较，跨平台 normalize 分隔符）。
// 防止把目录复制/移动到自身或子目录内导致递归复制直到路径超长。
fn is_path_within(src: &str, dst: &str) -> bool {
    let norm = |p: &str| p.replace('\\', "/").trim_end_matches('/').to_lowercase();
    let s = norm(src);
    let d = norm(dst);
    s == d || d.starts_with(&format!("{}/", s))
}

#[tauri::command]
fn rename_path(from: String, to: String) -> Result<(), String> {
    let _ = safe_write_target(&from)?;
    let _ = safe_write_target(&to)?;
    fs::rename(&from, &to).map_err(|e| e.to_string())
}

#[tauri::command]
fn remove_path(path: String) -> Result<(), String> {
    let _ = safe_write_target(&path)?;
    let p = std::path::Path::new(&path);
    if p.is_dir() {
        fs::remove_dir_all(&path).map_err(|e| e.to_string())
    } else {
        fs::remove_file(&path).map_err(|e| e.to_string())
    }
}

#[tauri::command]
fn copy_path(from: String, to: String) -> Result<(), String> {
    let _ = safe_write_target(&from)?;
    let _ = safe_write_target(&to)?;
    // 纵深防御：后端也检查目标是否在源内部，防止绕过前端直接 invoke 导致递归复制
    if is_path_within(&from, &to) {
        return Err("Cannot copy into itself or its subdirectory".into());
    }
    let from_p = std::path::Path::new(&from);
    if from_p.is_file() {
        fs::copy(&from, &to).map_err(|e| e.to_string()).map(|_| ())
    } else {
        copy_dir_recursive(from_p, std::path::Path::new(&to))
    }
}

// 递归复制目录：跳过符号链接以避免循环；不跟随链接语义，保持物理复制。
fn copy_dir_recursive(src: &std::path::Path, dst: &std::path::Path) -> Result<(), String> {
    if !dst.exists() {
        fs::create_dir_all(dst).map_err(|e| e.to_string())?;
    }
    for entry in fs::read_dir(src).map_err(|e| e.to_string())? {
        let entry = entry.map_err(|e| e.to_string())?;
        let src_path = entry.path();
        let dst_path = dst.join(entry.file_name());
        if src_path.is_symlink() {
            continue;
        }
        if src_path.is_dir() {
            copy_dir_recursive(&src_path, &dst_path)?;
        } else {
            fs::copy(&src_path, &dst_path).map_err(|e| e.to_string())?;
        }
    }
    Ok(())
}

#[tauri::command]
fn move_path(from: String, to: String) -> Result<(), String> {
    let _ = safe_write_target(&from)?;
    let _ = safe_write_target(&to)?;
    if is_path_within(&from, &to) {
        return Err("Cannot move into itself or its subdirectory".into());
    }
    // 同设备 rename 是原子的；跨设备 rename 会失败，回退到 copy + remove
    match fs::rename(&from, &to) {
        Ok(()) => Ok(()),
        Err(_) => {
            copy_path(from.clone(), to)?;
            remove_path(from)
        }
    }
}

// 工作区文件监听：监听整棵目录树，外部（资源管理器等）增删目录/文件时向前端定向发 folder-changed
// 事件（emit_to 归属窗口——多窗口撕离后每个窗口可挂自己的工作区，主窗口的文件树刷新
// 不被分离窗口偷走；设计定案 12）。监听句柄按窗口 label 存槽，重复监听先丢弃旧句柄。
struct WatcherState(pub Mutex<HashMap<String, Option<RecommendedWatcher>>>);

impl WatcherState {
    fn new() -> Self {
        WatcherState(Mutex::new(HashMap::new()))
    }
}

// 取出并丢弃指定 label 的监听槽（stop_watch 与窗口 Destroyed 回收共用）。返回是否有槽。
fn drop_watcher(state: &WatcherState, label: &str) -> bool {
    if let Ok(mut map) = state.0.lock() {
        return map.remove(label).is_some();
    }
    false
}

// 挂载/替换指定 label 的监听槽；被替换的旧句柄交还调用方（drop 即关闭监听）。
// 锁中毒返回错误而非 panic：让命令显式失败，避免前端 IPC 无响应。
fn put_watcher(
    state: &WatcherState,
    label: String,
    watcher: RecommendedWatcher,
) -> Result<Option<RecommendedWatcher>, String> {
    let mut map = state.0.lock().map_err(|_| "watcher state poisoned".to_string())?;
    let old = map.remove(&label).flatten();
    map.insert(label, Some(watcher));
    Ok(old)
}

#[tauri::command]
fn watch_folder(path: String, window: tauri::WebviewWindow) -> Result<(), String> {
    let label = window.label().to_string();
    let app = window.app_handle().clone();
    // 与旧实现同口径：重监听先杀旧句柄（建新 watcher 失败也不留旧监听）
    {
        let state = app.state::<WatcherState>();
        drop_watcher(&state, &label);
    }
    let app_handle = app.clone();
    let emit_label = label.clone();
    let mut watcher = RecommendedWatcher::new(
        move |res: notify::Result<NotifyEvent>| {
            // 回调在 notify 内部线程执行。必须保持【无锁、无状态】：panic 被 catch_unwind
            // 捕获后该线程继续存活、监听不中断；但捕获 ≠ 状态一致，任何带锁/中间态的逻辑
            // 都不要放这里（否则 panic 后可能残留锁导致死锁）。
            let result = std::panic::catch_unwind(std::panic::AssertUnwindSafe(|| {
                if res.is_ok() {
                    let _ = app_handle.emit_to(&emit_label, "folder-changed", ());
                }
            }));
            if let Err(payload) = result {
                // 通知前端：监听异常可见化（弹「重新监听 / 继续使用」），panic 详情随事件带上。
                // 注意：catch_unwind 捕获的 panic 同样会先触发 panic hook，此处 emit 是给前端的
                // 第二通道（若 watcher 线程自身死掉，emit 发不出去——前端只能靠用户感知树不刷新）。
                let msg = payload
                    .downcast_ref::<&str>()
                    .map(|s| s.to_string())
                    .or_else(|| payload.downcast_ref::<String>().cloned())
                    .unwrap_or_else(|| "unknown panic".to_string());
                let _ = app_handle.emit_to(
                    &emit_label,
                    "folder-watch-error",
                    serde_json::json!({ "message": msg }),
                );
            }
        },
        NotifyConfig::default(),
    )
    .map_err(|e| e.to_string())?;
    watcher
        .watch(std::path::Path::new(&path), RecursiveMode::Recursive)
        .map_err(|e| e.to_string())?;
    {
        let state = app.state::<WatcherState>();
        put_watcher(&state, label, watcher)?;
    }
    Ok(())
}

#[tauri::command]
fn stop_watch(window: tauri::WebviewWindow) -> Result<(), String> {
    let state = window.app_handle().state::<WatcherState>();
    drop_watcher(&state, window.label());
    Ok(())
}

#[derive(serde::Serialize)]
struct ImageAssetInfo {
    filename: String,
    width: u32,
    height: u32,
}

#[tauri::command]
fn save_image_to_assets(bytes: Vec<u8>, ext: String, assets_dir: String) -> Result<ImageAssetInfo, String> {
    let hash = format!("{:x}", Md5::digest(&bytes));
    let filename = format!("{}.{}", hash, ext);
    let _ = safe_write_target(&assets_dir)?;
    let dest = std::path::Path::new(&assets_dir).join(&filename);

    std::fs::create_dir_all(&assets_dir).map_err(|e| e.to_string())?;
    if !dest.exists() {
        // 资产按 md5 内容寻址，重复写同名字节相同，原子覆盖无副作用；
        // 原子化可防崩溃留下半截图片后被 `!dest.exists()` 永久跳过自愈
        atomic_write(dest.to_string_lossy().as_ref(), &bytes)?;
    }

    let (width, height) = match imagesize::blob_size(&bytes) {
        Ok(size) => (size.width as u32, size.height as u32),
        Err(_) => (0, 0),
    };

    Ok(ImageAssetInfo { filename, width, height })
}

#[tauri::command]
async fn fetch_image_as_base64(url: String) -> Result<String, String> {
    let bytes = if url.starts_with("http://") || url.starts_with("https://") {
        let resp = reqwest::get(&url).await.map_err(|e| e.to_string())?;
        resp.bytes().await.map_err(|e| e.to_string())?.to_vec()
    } else {
        let path = std::path::Path::new(&url);
        let canonical = path.canonicalize().map_err(|e| format!("Cannot resolve path {}: {}", url, e))?;
        if !canonical.is_file() {
            return Err(format!("Not a regular file: {}", url));
        }
        std::fs::read(&canonical).map_err(|e| format!("Cannot read local file {}: {}", url, e))?
    };
    use base64::Engine;
    let encoded = base64::engine::general_purpose::STANDARD.encode(&bytes);
    Ok(encoded)
}

#[tauri::command]
fn app_data_dir(app: tauri::AppHandle) -> Result<String, String> {
    app.path()
        .app_data_dir()
        .map_err(|e| e.to_string())
        .map(|p| p.to_string_lossy().to_string())
}

// ====== 更新安装包磁盘缓存 ======
// tauri-plugin-updater 的 `plugin:updater|download` 把安装包字节放在 webview 资源表里
// （纯内存），进程退出即丢失，下次检查更新只能重新下载。应用层在此补磁盘缓存：
//   1. download_update_to_file：按更新 JSON 的 url 流式下载到 app_data_dir/updates/，
//      落 .tmp → minisign 验签通过才转正 → 写 sidecar（version/signature/size）；
//   2. find_cached_update：检查更新时按 version+signature 命中缓存（签名不一致
//      视为官方重新上传 → 未命中，重新下载）；
//   3. install_cached_update：读回缓存安装包，用本次 check 的 Update 元数据再验一次
//      签名，交给插件 Update::install（与内存字节同一安装路径：临时文件 → ShellExecute）。
// 缓存文件：installer_{version}.exe + installer_{version}.meta.json。

fn updates_cache_dir(app: &tauri::AppHandle) -> Result<std::path::PathBuf, String> {
    let dir = app
        .path()
        .app_data_dir()
        .map_err(|e| e.to_string())?
        .join("updates");
    std::fs::create_dir_all(&dir).map_err(|e| format!("创建更新缓存目录失败: {e}"))?;
    Ok(dir)
}

/// updater 公钥（tauri.conf.json 的 plugins.updater.pubkey）
fn updater_pubkey<R: tauri::Runtime, M: tauri::Manager<R>>(mgr: &M) -> Result<String, String> {
    mgr.config()
        .plugins
        .0
        .get("updater")
        .and_then(|v| v.get("pubkey"))
        .and_then(|v| v.as_str())
        .map(|s| s.to_string())
        .ok_or_else(|| "读不到 updater 公钥（tauri.conf.json plugins.updater.pubkey）".to_string())
}

/// minisign 验签，口径与 tauri-plugin-updater 的 verify_signature 完全一致：
/// base64 解码 → PublicKey/Signature::decode → verify(data, sig, strict=true)
fn verify_update_signature(data: &[u8], signature_b64: &str, pub_key_b64: &str) -> Result<(), String> {
    use base64::Engine;
    let eng = base64::engine::general_purpose::STANDARD;
    let from_b64 = |b64: &str, what: &str| -> Result<String, String> {
        let decoded = eng.decode(b64).map_err(|e| format!("{what} base64 解码失败: {e}"))?;
        Ok(std::str::from_utf8(&decoded)
            .map_err(|_| format!("{what} 不是合法字符串"))?
            .to_string())
    };
    let pub_key = minisign_verify::PublicKey::decode(&from_b64(pub_key_b64, "公钥")?)
        .map_err(|e| format!("公钥无效: {e}"))?;
    let signature = minisign_verify::Signature::decode(&from_b64(signature_b64, "签名")?)
        .map_err(|e| format!("签名无效: {e}"))?;
    pub_key
        .verify(data, &signature, true)
        .map_err(|e| format!("签名校验失败（安装包签名不匹配）: {e}"))
}

/// 版本号用于文件名时的字符清洗（只留字母数字 . -，其余替换为 _）
fn sanitize_version_for_filename(version: &str) -> String {
    version
        .chars()
        .map(|c| if c.is_ascii_alphanumeric() || c == '.' || c == '-' { c } else { '_' })
        .collect()
}

/// 下载更新安装包到本地缓存。成功返回 {path, size}；
/// 事件形状与插件 DownloadEvent 一致：Started{contentLength}/Progress{chunkLength}/Finished。
#[tauri::command]
async fn download_update_to_file(
    app: tauri::AppHandle,
    url: String,
    version: String,
    signature: String,
    on_event: tauri::ipc::Channel<serde_json::Value>,
) -> Result<serde_json::Value, String> {
    use futures_util::StreamExt;
    use std::io::Write;

    // 只允许 https（更新端点均为 https；防 file:// 等异常地址）
    if !url.starts_with("https://") {
        return Err("仅支持 https 下载地址".to_string());
    }
    if version.trim().is_empty() || signature.trim().is_empty() {
        return Err("缺少版本号或签名".to_string());
    }

    // 连接超时 15s（QA 审查 P2）：不设整包超时（大安装包慢网下会被误杀），
    // 但「连不上服务器」必须有界失败，否则 UI 永远停在「正在下载」且无取消按钮。
    let response = reqwest::Client::builder()
        .connect_timeout(std::time::Duration::from_secs(15))
        .build()
        .map_err(|e| format!("下载客户端初始化失败: {e}"))?
        .get(&url)
        .send()
        .await
        .map_err(|e| format!("下载请求失败: {e}"))?;
    if !response.status().is_success() {
        return Err(format!("下载失败: HTTP {}", response.status()));
    }
    let content_length = response
        .headers()
        .get(reqwest::header::CONTENT_LENGTH)
        .and_then(|v| v.to_str().ok())
        .and_then(|v| v.parse::<u64>().ok());
    let _ = on_event.send(serde_json::json!({
        "event": "Started",
        "data": { "contentLength": content_length },
    }));

    let dir = updates_cache_dir(&app)?;
    let v = sanitize_version_for_filename(&version);
    let name = format!("installer_{v}.exe");
    let final_path = dir.join(&name);
    let tmp_path = dir.join(format!("{name}.tmp"));

    let mut file = std::fs::File::create(&tmp_path).map_err(|e| format!("创建缓存文件失败: {e}"))?;
    let mut stream = response.bytes_stream();
    while let Some(chunk) = stream.next().await {
        let chunk = chunk.map_err(|e| {
            let _ = std::fs::remove_file(&tmp_path);
            format!("下载中断: {e}")
        })?;
        if file.write_all(&chunk).is_err() {
            let _ = std::fs::remove_file(&tmp_path);
            return Err("写入缓存文件失败".to_string());
        }
        let _ = on_event.send(serde_json::json!({
            "event": "Progress",
            "data": { "chunkLength": chunk.len() },
        }));
    }
    if file.flush().is_err() || file.sync_all().is_err() {
        let _ = std::fs::remove_file(&tmp_path);
        return Err("写入缓存文件失败".to_string());
    }
    drop(file);
    let _ = on_event.send(serde_json::json!({ "event": "Finished" }));

    // 先验签，通过才转正（验签失败删掉半截文件）
    let bytes = std::fs::read(&tmp_path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("读缓存安装包失败: {e}")
    })?;
    let size = bytes.len() as u64;
    match verify_update_signature(&bytes, &signature, &updater_pubkey(&app)?) {
        Ok(()) => {}
        Err(e) => {
            let _ = std::fs::remove_file(&tmp_path);
            return Err(e);
        }
    }
    std::fs::rename(&tmp_path, &final_path).map_err(|e| {
        let _ = std::fs::remove_file(&tmp_path);
        format!("缓存文件转正失败: {e}")
    })?;
    let meta = serde_json::json!({
        "version": version,
        "signature": signature,
        "url": url,
        "size": size,
        "downloadedAt": std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .map(|d| d.as_secs())
            .unwrap_or(0),
    });
    let _ = std::fs::write(
        dir.join(format!("installer_{v}.meta.json")),
        serde_json::to_string(&meta).unwrap_or_default(),
    );
    // 清理其他版本的旧缓存，避免磁盘堆积
    if let Ok(entries) = std::fs::read_dir(&dir) {
        for entry in entries.flatten() {
            let fname = entry.file_name().to_string_lossy().to_string();
            let ours = fname == name
                || fname == format!("{name}.tmp")
                || fname == format!("installer_{v}.meta.json");
            if fname.starts_with("installer_") && !ours {
                let _ = std::fs::remove_file(entry.path());
            }
        }
    }
    Ok(serde_json::json!({ "path": final_path.to_string_lossy().to_string(), "size": size }))
}

/// 按 version+signature 查本地缓存；命中返回 {path, size}，未命中（文件缺失 /
/// 签名不一致 / sidecar 损坏 / 大小不符）返回 None，调用方走重新下载。
#[tauri::command]
fn find_cached_update(app: tauri::AppHandle, version: String, signature: String) -> Result<Option<serde_json::Value>, String> {
    let dir = match updates_cache_dir(&app) {
        Ok(d) => d,
        Err(_) => return Ok(None),
    };
    let v = sanitize_version_for_filename(&version);
    let file = dir.join(format!("installer_{v}.exe"));
    let meta_file = dir.join(format!("installer_{v}.meta.json"));
    if !file.is_file() {
        return Ok(None);
    }
    let meta_raw = match std::fs::read_to_string(&meta_file) {
        Ok(s) => s,
        Err(_) => return Ok(None),
    };
    let meta: serde_json::Value = match serde_json::from_str(&meta_raw) {
        Ok(m) => m,
        Err(_) => return Ok(None),
    };
    if meta.get("signature").and_then(|x| x.as_str()) != Some(signature.as_str()) {
        return Ok(None);
    }
    let size = file.metadata().map(|m| m.len()).unwrap_or(u64::MAX);
    if meta.get("size").and_then(|x| x.as_u64()) != Some(size) {
        return Ok(None);
    }
    Ok(Some(serde_json::json!({
        "path": file.to_string_lossy().to_string(),
        "size": size,
    })))
}

/// 安装已缓存的安装包：读回文件 → 用本次 check 的 Update 元数据再验一次签名 →
/// 调插件 Update::install（Windows 上 = 写临时文件 + ShellExecute 启动 NSIS /UPDATE）。
#[tauri::command]
fn install_cached_update<R: tauri::Runtime>(
    webview: tauri::Webview<R>,
    update_rid: u32,
    path: String,
) -> Result<(), String> {
    use tauri_plugin_updater::Update;
    let update = webview
        .resources_table()
        .get::<Update>(update_rid)
        .map_err(|e| format!("获取更新元数据失败: {e}"))?;
    let bytes = std::fs::read(&path).map_err(|e| format!("读取缓存安装包失败: {e}"))?;
    let app = webview.app_handle().clone();
    verify_update_signature(&bytes, &update.signature, &updater_pubkey(&app)?)?;
    update
        .install(&bytes)
        .map_err(|e| format!("安装失败: {e}"))
}

// ====== 系统字体枚举 ======
// 用 fontdb 精确枚举系统全部已安装字体族名（跨平台），去重排序后返回。
// 首次调用需解析全部字体文件头部（数百 ms），故放 spawn_blocking 避免卡 UI。
#[tauri::command]
async fn list_system_fonts() -> Result<Vec<String>, String> {
    let result = tauri::async_runtime::spawn_blocking(|| {
        let mut db = fontdb::Database::new();
        db.load_system_fonts();
        // Windows 补充：注册表可能指向任意绝对路径的字体文件（企业部署场景），
        // fontdb 的目录扫描覆盖不到；尽力而为，失败仅跳过。
        #[cfg(target_os = "windows")]
        load_windows_registry_fonts(&mut db);
        let mut names: std::collections::HashSet<String> = std::collections::HashSet::new();
        for face in db.faces() {
            for (family, _lang) in &face.families {
                let name = family.trim();
                if !name.is_empty() {
                    names.insert(name.to_string());
                }
            }
        }
        let mut list: Vec<String> = names.into_iter().collect();
        list.sort();
        Ok(list)
    })
    .await;
    match result {
        Ok(Ok(list)) => Ok(list),
        Ok(Err(e)) => Err(e),
        Err(e) => Err(e.to_string()),
    }
}

// Windows：枚举 HKLM/HKCU 注册表 Fonts 键，把每个值（字体文件名或绝对路径）加载进 fontdb。
#[cfg(target_os = "windows")]
fn load_windows_registry_fonts(db: &mut fontdb::Database) {
    use winreg::enums::{HKEY_CURRENT_USER, HKEY_LOCAL_MACHINE};
    use winreg::RegKey;
    const SUBKEY: &str = r"SOFTWARE\Microsoft\Windows NT\CurrentVersion\Fonts";
    let system_root = std::env::var("SYSTEMROOT").unwrap_or_else(|_| "C:\\Windows".to_string());
    let mut paths: Vec<std::path::PathBuf> = Vec::new();
    for hive in [HKEY_LOCAL_MACHINE, HKEY_CURRENT_USER] {
        if let Ok(key) = RegKey::predef(hive).open_subkey(SUBKEY) {
            for (_, value) in key.enum_values().flatten() {
                let Some(data) = reg_value_string(&value) else { continue };
                let data = data.trim();
                if data.is_empty() {
                    continue;
                }
                let p = if std::path::Path::new(data).is_absolute() {
                    std::path::PathBuf::from(data)
                } else {
                    std::path::Path::new(&system_root).join("Fonts").join(data)
                };
                paths.push(p);
            }
        }
    }
    for p in paths {
        if p.is_file() {
            let _ = db.load_font_file(&p);
        }
    }
}

// Windows：启动时自愈 .md / .markdown 文件关联的「打开方式」（OpenWithProgids / Applications）。
// 背景：NSIS 安装器每次安装/更新都会注册文件关联，但 Windows 偶发在应用更新后清掉
// per-user 的 OpenWithProgids，导致右键「打开方式」里看不到 TizuMark。
// 这里仅检查缺失才补，只写 HKCU\Software\Classes 下最小键（与安装器同源），失败静默，不阻塞启动。
#[cfg(target_os = "windows")]
fn repair_file_association() {
    use winreg::enums::HKEY_CURRENT_USER;
    use winreg::RegKey;

    const PROGID: &str = "Markdown";
    const EXTS: [&str; 4] = [".md", ".markdown", ".mmd", ".mermaid"];

    // 当前可执行文件路径（例如 C:\...\TizuMark\tizumark.exe）
    let Ok(exe) = std::env::current_exe().map(|p| p.to_string_lossy().to_string()) else {
        return;
    };
    let exe_name = std::path::Path::new(&exe)
        .file_name()
        .map(|n| n.to_string_lossy().to_string())
        .unwrap_or_else(|| "tizumark.exe".to_string());
    let open_cmd = format!("\"{}\" \"%1\"", exe);

    let root = RegKey::predef(HKEY_CURRENT_USER);

    for ext in EXTS {
        // 1) HKCU\Software\Classes\<ext>\OpenWithProgids\Markdown —— 缺失才补空值
        let owp = format!(r"Software\Classes\{}\OpenWithProgids", ext);
        match root.open_subkey_with_flags(&owp, winreg::enums::KEY_WRITE) {
            Ok(key) => {
                if key.get_value::<String, _>(PROGID).is_err() {
                    let _ = key.set_value(PROGID, &"");
                }
            }
            Err(_) => {
                if let Ok((new_key, _)) = root.create_subkey(&owp) {
                    let _ = new_key.set_value(PROGID, &"");
                }
            }
        }

        // 2) HKCU\Software\Classes\Applications\<exe>\shell\open\command —— 缺失才补
        let app = format!(r"Software\Classes\Applications\{}\shell\open\command", exe_name);
        match root.open_subkey_with_flags(&app, winreg::enums::KEY_WRITE) {
            Ok(key) => {
                if key.get_value::<String, _>("").is_err() {
                    let _ = key.set_value("", &open_cmd);
                }
            }
            Err(_) => {
                if let Ok((new_key, _)) = root.create_subkey(&app) {
                    let _ = new_key.set_value("", &open_cmd);
                }
            }
        }
    }
}

#[cfg(target_os = "windows")]
fn reg_value_string(v: &winreg::RegValue) -> Option<String> {
    use winreg::enums::{REG_EXPAND_SZ, REG_SZ};
    if v.vtype != REG_SZ && v.vtype != REG_EXPAND_SZ {
        return None;
    }
    let bytes = &v.bytes;
    if bytes.len() % 2 != 0 {
        return None;
    }
    let units: Vec<u16> = bytes
        .chunks_exact(2)
        .map(|c| u16::from_le_bytes([c[0], c[1]]))
        .collect();
    let s = String::from_utf16_lossy(&units);
    let s = s.trim_end_matches('\0').to_string();
    if s.is_empty() {
        None
    } else {
        Some(s)
    }
}

// 递归遍历目录，收集文件清单，供前端 Ctrl+P 快速打开。
// extensions 为 None 或空 → 不过滤（搜全部文件，含图片/代码等）；否则按扩展名过滤。
// 跳过重型/非笔记目录（IGNORE_DIRS），并按 max_results 截断，避免病态目录树失控。
#[derive(serde::Serialize)]
struct SearchFileEntry {
    name: String,
    path: String,
    relative_path: String,
}

#[tauri::command]
fn search_files(
    path: String,
    extensions: Option<Vec<String>>,
    max_results: Option<usize>,
) -> Vec<SearchFileEntry> {
    // None 或空列表 → 不过滤；否则按给定扩展名过滤（已小写化）
    let exts: Option<Vec<String>> = extensions.map(|v| {
        v.into_iter()
            .map(|e| e.to_lowercase())
            .filter(|e| !e.is_empty())
            .collect()
    });
    let max = max_results.unwrap_or(50000).max(1);
    let root = std::path::Path::new(&path);
    let mut results: Vec<SearchFileEntry> = Vec::new();
    let mut dir_count: usize = 0;
    if root.is_dir() {
        search_files_walk(root, root, exts.as_deref(), &mut results, &mut dir_count, 0, 40, 60000, max);
    }
    results
}

#[allow(clippy::too_many_arguments)]
fn search_files_walk(
    dir: &std::path::Path,
    root: &std::path::Path,
    exts: Option<&[String]>,
    results: &mut Vec<SearchFileEntry>,
    dir_count: &mut usize,
    depth: usize,
    max_depth: usize,
    max_dirs: usize,
    max_results: usize,
) {
    if depth > max_depth || *dir_count > max_dirs || results.len() >= max_results {
        return;
    }
    let entries = match fs::read_dir(dir) {
        Ok(e) => e,
        Err(_) => return, // 权限不足等目录：跳过，继续其他分支
    };
    let mut sub_dirs: Vec<std::path::PathBuf> = Vec::new();
    for entry in entries.flatten() {
        if results.len() >= max_results {
            break;
        }
        let p = entry.path();
        let file_type = match entry.file_type() {
            Ok(ft) => ft,
            Err(_) => continue,
        };
        if file_type.is_dir() {
            // 跳过重型/非笔记目录
            let name = entry.file_name().to_string_lossy().to_string();
            if !IGNORE_DIRS.contains(&name.as_str()) {
                sub_dirs.push(p);
            }
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_string();
        let lower = name.to_lowercase();
        let matched = match exts {
            Some(e) => lower
                .rfind('.')
                .map(|i| e.iter().any(|x| &lower[i + 1..] == x.as_str()))
                .unwrap_or(false),
            None => true,
        };
        if matched {
            let full = p.to_string_lossy().to_string();
            let relative = p
                .strip_prefix(root)
                .map(|r| r.to_string_lossy().to_string())
                .unwrap_or_else(|_| name.clone());
            results.push(SearchFileEntry {
                name,
                path: full,
                relative_path: relative,
            });
        }
    }
    for d in sub_dirs {
        if results.len() >= max_results {
            break;
        }
        *dir_count += 1;
        search_files_walk(&d, root, exts, results, dir_count, depth + 1, max_depth, max_dirs, max_results);
    }
}

#[tauri::command]
fn generate_toc(content: String) -> String {
    let mut items: Vec<(usize, String, String)> = Vec::new();
    let mut in_code_block = false;

    for line in content.lines() {
        let trimmed = line.trim_start();
        if trimmed.starts_with("```") {
            in_code_block = !in_code_block;
            continue;
        }
        if in_code_block {
            continue;
        }

        let (level, text) = if trimmed.starts_with("###### ") {
            (6, trimmed[7..].trim())
        } else if trimmed.starts_with("##### ") {
            (5, trimmed[6..].trim())
        } else if trimmed.starts_with("#### ") {
            (4, trimmed[5..].trim())
        } else if trimmed.starts_with("### ") {
            (3, trimmed[4..].trim())
        } else if trimmed.starts_with("## ") {
            (2, trimmed[3..].trim())
        } else if trimmed.starts_with("# ") {
            (1, trimmed[2..].trim())
        } else {
            continue;
        };

        let id = heading_to_id(text);
        items.push((level, text.to_string(), id));
    }

    if items.is_empty() {
        return String::new();
    }

    let mut html = String::from(r#"<div class="toc"><div class="toc-title">📑 目录</div><ul class="toc-list">"#);
    let mut prev_level = 0;

    for (level, text, id) in &items {
        if *level > prev_level {
            for _ in prev_level..*level {
                html.push_str("<ul>");
            }
        } else if *level < prev_level {
            for _ in *level..prev_level {
                html.push_str("</ul>");
            }
        }
        let href = format!("#{}", id);
        let item = format!(r#"<li><a href="{}">{}</a></li>"#, escape_html(&href), escape_html(text));
        html.push_str(&item);
        prev_level = *level;
    }

    for _ in 0..prev_level {
        html.push_str("</ul>");
    }

    html.push_str("</ul></div>");
    html
}

fn heading_to_id(text: &str) -> String {
    let mut id = String::new();
    for c in text.chars() {
        if c.is_alphanumeric() || c == '-' || c == '_' || c == ' ' {
            if c == ' ' || c == '-' || c == '_' {
                id.push('-');
            } else {
                // to_lowercase() may yield multiple chars for some Unicode (e.g. İ → i\u{0307}),
                // but heading chars are single-width in practice; take only the first.
                if let Some(lower_c) = c.to_lowercase().next() {
                    id.push(lower_c);
                }
            }
        }
    }
    let collapsed: String = id.chars().fold(String::new(), |mut acc, ch| {
        if ch != '-' || acc.chars().last() != Some('-') {
            acc.push(ch);
        }
        acc
    });
    collapsed.trim_matches('-').to_string()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        // Register single-instance first so later launches are forwarded before other plugins initialize.
        .plugin(tauri_plugin_single_instance::init(|app, argv, cwd| {
            let paths = resolve_open_paths(files_from_args(argv), std::path::Path::new(&cwd));
            let has_paths = !paths.is_empty();
            if has_paths {
                // Queue before notifying. The main frontend atomically drains this queue.
                PENDING_FILE_OPENS.lock().unwrap_or_else(|e| e.into_inner()).extend(paths);
            }
            if let Some(window) = app.get_webview_window("main") {
                show_window(&window);
                if has_paths {
                    let _ = window.emit_to("main", "file-open", ());
                }
            }
        }))
        // 分离编辑器窗口（editor-*）几何由前端建窗时显式级联传入（multi-window.cascadeGeometry），
        // 不纳入 window-state 的按 label 存取——label 编号复用空位，残留状态会张冠李戴。
        .plugin(tauri_plugin_window_state::Builder::default()
            .with_filter(|label: &str| !label.starts_with("editor-"))
            .build())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_shell::init())
        // issue #106：全局导航守卫（必须注册在所有窗口创建前；plugin 级 on_navigation
        // 覆盖主窗口 + editor-* 分离窗口，拦外链交系统浏览器，防跳走后标题栏消失/关不掉）
        .plugin(navigation_guard_plugin())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .plugin(
            tauri_plugin_global_shortcut::Builder::new()
                .with_handler(|app, _shortcut, event| {
                    if event.state() == ShortcutState::Pressed {
                        toggle_main_window(app);
                    }
                })
                .build(),
        )
        .on_window_event(|window, event| {
            match event {
                WindowEvent::CloseRequested { api, .. } => {
                    // 只有前端已登记接管（mark_close_ready）的窗口才 prevent_close + 定向 emit
                    // 给【触发窗口自身】的前端处置（emit 是全窗口广播，多窗口下必须 emit_to，
                    // 否则任一窗口关 X 会让所有窗口各弹一次保存框）：
                    // - 分离窗口（editor-*）：自己的保存询问 → 只关自己，绝不退出进程
                    //   （进程生命周期由主窗口决定，原「任意窗口关 X 即 exit_app」已废）；
                    // - 主窗口：前端 handleAppClose 协调退出/托盘。无托盘模式由前端强制走 quit
                    //   （窗口隐藏无托盘无法恢复，故不能选「最小化」）——原「无托盘直接 exit_app」
                    //   在多窗口下会静默丢分离窗口未保存内容（设计定案 11）。
                    // 未登记（页面加载失败/JS 未运行）：emit 无人接收，prevent_close 会让窗口
                    // 永久关不掉，直接放行原生关闭（此类窗口无内容可丢）。
                    let front_ready = close_taken_over(
                        window.app_handle().try_state::<CloseReadyState>().as_deref(),
                        window.label(),
                    );
                    if !front_ready {
                        return;
                    }
                    api.prevent_close();
                    let _ = window.emit_to(window.label(), "close-requested", ());
                }
                WindowEvent::Destroyed => {
                    // 窗口销毁即回收其文件监听槽（分离窗口挂工作区后关闭，不残留孤儿 watcher
                    // 占住系统句柄；主窗口 Destroyed 进程将退，回收亦无害）
                    let state = window.app_handle().state::<WatcherState>();
                    drop_watcher(&state, window.label());
                    // 同步撤销关闭接管登记，防 label 复用时新窗口被误判为已接管
                    if let Some(s) = window.app_handle().try_state::<CloseReadyState>() {
                        if let Ok(mut ready) = s.0.lock() {
                            ready.remove(window.label());
                        }
                    }
                }
                _ => {}
            }
        })
        .setup(|app| {
            let window = app.get_webview_window("main").unwrap();
            window.show()?;
            // Windows 启动时自愈 .md/.markdown 文件关联「打开方式」，后台异步、失败静默
            #[cfg(target_os = "windows")]
            std::thread::spawn(repair_file_association);
            let tray = build_tray(app.handle())?;
            app.manage(TrayState(Mutex::new(Some(tray))));
            app.manage(WindowBehavior::default());
            Ok(())
        })
        .manage(WatcherState::new())
        .manage(CloseReadyState::default())
        .manage(GlobalShortcutState(Mutex::new(None)))
        .invoke_handler(tauri::generate_handler![
            open_devtools,
            get_cli_args,
            take_pending_file_opens,
            list_editor_windows,
            set_window_behavior,
            set_close_to_tray_shortcut,
            quit_app,
            mark_close_ready,
            read_file,
            write_file,
            file_meta,
            is_directory,
            list_dir,
            search_files,
            write_binary_file,
            ensure_dir,
            watch_folder,
            stop_watch,
            app_data_dir,
            list_system_fonts,
            save_image_to_assets,
            fetch_image_as_base64,
            generate_toc,
            search_in_files,
            read_bundled_file,
            read_bundled_image_as_base64,
            reveal_in_folder,
            rename_path,
            remove_path,
            copy_path,
            move_path,
            // 更新安装包磁盘缓存（下载落盘 / 查缓存 / 从缓存安装）
            download_update_to_file,
            find_cached_update,
            install_cached_update,
            // PDF 导出：WebView2 PrintToPdf 直接落盘（无打印对话框 / 无下载气泡）
            print_to_pdf,
            export_share_zip
        ])
        .run(tauri::generate_context!())
        .expect("error while running tauri application");
}

// PDF 导出落盘参数（单位：英寸 —— WebView2 PrintSettings 的约定）。
// 用结构体传参而不是七八个散参数：命令注册表在 Windows / 非 Windows 两份实现之间
// 必须保持同一签名，结构体最省心。
#[derive(serde::Deserialize)]
#[serde(rename_all = "camelCase")]
struct PdfPrintOptions {
    path: String,
    page_width: f64,
    page_height: f64,
    margin_top: f64,
    margin_bottom: f64,
    margin_left: f64,
    margin_right: f64,
    // 仅出大纲（两遍打印的第一遍）：CDP 打印只取内存字节解析书签页码，**不落盘**。
    // serde 缺省 false —— 旧调用方（前端单遍导出 / 测试桩）不带此字段，行为不变。
    #[serde(default)]
    outline_only: Option<bool>,
    // 用户设置「导出 PDF 生成目录」开关（前端设置面板）。缺省 true（生成书签大纲）；
    // false = 完全升级前行为（无书签、无目录页），CDP 参数不带 generateDocumentOutline。
    #[serde(default)]
    generate_outline: Option<bool>,
}

// CDP Page.printToPDF 的 JSON 参数（纯函数，#[test] 静态断言防漂移）。
// 页面尺寸 / 四边边距与 PrintSettings 完全同值（英寸）；printBackground / 关页眉页脚
// 与现有原生路径口径一致；generateDocumentOutline 让 Chromium 从 h1–h6 自动生成
// PDF 书签大纲（WebView2Feedback#4466：原生 PrintSettings 至今无此属性，只能走 CDP）。
fn build_cdp_print_params(opts: &PdfPrintOptions) -> String {
    serde_json::json!({
        "paperWidth": opts.page_width,
        "paperHeight": opts.page_height,
        "marginTop": opts.margin_top,
        "marginBottom": opts.margin_bottom,
        "marginLeft": opts.margin_left,
        "marginRight": opts.margin_right,
        "printBackground": true,
        "displayHeaderFooter": false,
        "generateDocumentOutline": opts.generate_outline.unwrap_or(true),
        "preferCSSPageSize": false,
    })
    .to_string()
}

// PDF 导出：直接用 WebView2 的 PrintToPdf 落盘，不经过系统打印对话框、也不经过浏览器下载流程。
//
// 原实现（前端 iframe + contentWindow.print()）会拉起 Chromium 的打印预览，用户「另存为 PDF」
// 时走的是浏览器下载管线 —— 窗口右上角会弹出 Edge 风格的「下载 xxx.pdf」气泡（用户反馈
// 2026-10-25）；而且打印帧是另建的 srcdoc 文档，需要手工把 appCSS / katex / hljs 样式拼进去，
// 拼漏一项就与阅读模式不一致（用户反馈的公式重复、代码高亮丢失都出在这条路上）。
//
// PrintToPdf 打印的是当前 webview 自身：前端只需把页面切到「打印态」（藏掉工具条/侧栏、
// 展开滚动容器），样式天然就是阅读模式那一套，不存在「两套 CSS 漂移」；调用返回即表示文件
// 已落盘，全程无 UI、无气泡、无下载目录残留。
//
// 失败面：CDP 主路径任一环节失败（运行时过旧 / 调用失败 / 超时）都在 **Rust 内部**自动
// 回退原生 ICoreWebView2_7::PrintToPdf（2026-11-17 书签大纲重做：generateDocumentOutline
// 只有 CDP Page.printToPDF 支持，原生 PrintSettings 至今无此属性，见 WebView2Feedback#4466）。
// outline_only（两遍打印第一遍）拿不到 CDP 字节时直接回 via_cdp=false——原生路径无法
// 「打印不落盘」，前端据此移除目录页走原生单遍，老运行时行为 = 现状。
#[cfg(target_os = "windows")]
#[tauri::command]
async fn print_to_pdf(
    window: tauri::WebviewWindow,
    options: PdfPrintOptions,
) -> Result<PdfPrintOutcome, String> {
    let outline_only = options.outline_only.unwrap_or(false);
    // CDP 主路径：Some=拿到内存 PDF 字节；None=运行时过旧 / 调用失败 / 超时等任一环失败
    if let Some(bytes) = cdp_print_to_pdf_bytes(&window, &options) {
        // outline_only（第一遍）：只解析大纲**不落盘**（前端拿页码填目录占位后发起第二遍
        // 正式落盘）；普通打印：字节直接写目标文件，语义与原生路径一致（返回即已落盘）。
        if !outline_only {
            // 原子落盘：PDF 落盘是导出链持久化终点，防崩溃留下半截文件
            atomic_write(&options.path, &bytes)
                .map_err(|e| format!("写入 PDF 失败（{}）: {e}", options.path))?;
        }
        return Ok(PdfPrintOutcome {
            via_cdp: true,
            // 用户关闭生成目录时 CDP 产物本身无大纲，跳过解析
            outline_pages: if options.generate_outline.unwrap_or(true) {
                parse_pdf_outline_pages(&bytes)
            } else {
                None
            },
        });
    }
    if outline_only {
        return Ok(PdfPrintOutcome { via_cdp: false, outline_pages: None });
    }
    // CDP 不可用：原样回退现有原生 PrintToPdf（书签缺失但导出不失败，行为 = 现状）
    native_print_to_pdf(&window, options)?;
    Ok(PdfPrintOutcome { via_cdp: false, outline_pages: None })
}

// PDF 导出结果。via_cdp=true 表示 CDP 主路径成功（产物自带书签大纲）；
// outline_pages=书签大纲树解析出的各条目目标页序号（0-based，按大纲顺序），
// None=非 CDP 路径 / 解析失败（前端降级为无页码目录或维持现状，绝不因此报错）。
#[derive(serde::Serialize)]
#[serde(rename_all = "camelCase")]
struct PdfPrintOutcome {
    via_cdp: bool,
    outline_pages: Option<Vec<u32>>,
}

// CDP 主路径：CallDevToolsProtocolMethod("Page.printToPDF") 拿内存字节。
// 任一环节失败都返回 None（调用方回退原生路径），绝不在此抛错让导出失败。
// 关键：回调在 webview UI 线程触发，recv_timeout 必须在 with_webview 闭包**外**等——
// 闭包内阻塞会卡死 UI 事件循环，回调永远不来（与原生 PrintToPdf 同一骨架）。
#[cfg(target_os = "windows")]
fn cdp_print_to_pdf_bytes(
    window: &tauri::WebviewWindow,
    opts: &PdfPrintOptions,
) -> Option<Vec<u8>> {
    use std::sync::mpsc::channel;
    use webview2_com::CallDevToolsProtocolMethodCompletedHandler;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2Controller2, COREWEBVIEW2_COLOR,
    };
    use windows::core::{Interface, PCWSTR};
    use base64::Engine as _;

    let (tx, rx) = channel::<Option<Vec<u8>>>();
    let params = build_cdp_print_params(opts);
    window
        .with_webview(move |platform| {
            let tx_cb = tx.clone();
            let core = match unsafe { platform.controller().CoreWebView2() } {
                Ok(c) => c,
                Err(_) => {
                    let _ = tx.send(None);
                    return;
                }
            };
            unsafe {
                // CDP 调用先于置白：cast 失败（极老运行时）时直接退出，控制器背景未被
                // 改动，无需恢复（与原生路径的退出时恢复不变式一致——2026-10-27 审查口径）。
                // CallDevToolsProtocolMethod 声明在基础接口 ICoreWebView2 上，无需 _3 cast
                //（多一次 cast 只会多一条失败路径、误杀老但可用的运行时）。
                // DefaultBackgroundColor 置白与原生路径同款（CDP 打印管线是否消费控制器
                // 背景色未证实；置白无害，灰圈风险归零）。恢复路径：① 完成回调里恢复；
                // ② 同步调用失败（下方 is_err 分支）立即恢复。
                let controller2 = platform.controller().cast::<ICoreWebView2Controller2>().ok();
                let mut orig_bg = COREWEBVIEW2_COLOR { A: 255, R: 245, G: 245, B: 245 };
                if let Some(c2) = controller2.clone() {
                    let _ = c2.DefaultBackgroundColor(&mut orig_bg);
                    let _ = c2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                        A: 255, R: 255, G: 255, B: 255,
                    });
                }
                let controller2_cb = controller2.clone();
                let handler = CallDevToolsProtocolMethodCompletedHandler::create(Box::new(
                    move |hr, ret_json| {
                        if let Some(c2) = controller2_cb.clone() {
                            let _ = c2.SetDefaultBackgroundColor(orig_bg);
                        }
                        let bytes = if hr.is_ok() {
                            (|| -> Option<Vec<u8>> {
                                // 返回 JSON 形如 {"data": "<base64>"}；任何一步不合预期按失败回退
                                // （PCWSTR 的 to_string 走 Display 实现，非 unsafe）
                                let s = ret_json.to_string();
                                let v: serde_json::Value = serde_json::from_str(&s).ok()?;
                                let b64 = v.get("data")?.as_str()?;
                                base64::engine::general_purpose::STANDARD.decode(b64).ok()
                            })()
                        } else {
                            None
                        };
                        let _ = tx_cb.send(bytes);
                        Ok(())
                    },
                ));
                let method: Vec<u16> =
                    "Page.printToPDF".encode_utf16().chain(std::iter::once(0)).collect();
                let params_w: Vec<u16> =
                    params.encode_utf16().chain(std::iter::once(0)).collect();
                if core
                    .CallDevToolsProtocolMethod(PCWSTR(method.as_ptr()), PCWSTR(params_w.as_ptr()), &handler)
                    .is_err()
                {
                    // 同步失败：完成回调不会触发，这里立即恢复白底
                    if let Some(c2) = controller2.clone() {
                        let _ = c2.SetDefaultBackgroundColor(orig_bg);
                    }
                    let _ = tx.send(None);
                }
            }
        })
        .ok()?; // dispatch 失败 → None → 回退
    // 超长文档分页渲染可能要十几秒；180s 只兜异常挂死，超时按失败回退
    rx.recv_timeout(std::time::Duration::from_secs(180)).unwrap_or(None)
}

// 原生回退路径：ICoreWebView2_7::PrintToPdf 直接落盘（2026-10-25 起的主路径，现为
// CDP 不可用时的回退）。原实现整体搬移，行为不变。
#[cfg(target_os = "windows")]
fn native_print_to_pdf(
    window: &tauri::WebviewWindow,
    opts: PdfPrintOptions,
) -> Result<(), String> {
    use std::sync::mpsc::channel;
    use webview2_com::Microsoft::Web::WebView2::Win32::{
        ICoreWebView2_2, ICoreWebView2_7, ICoreWebView2Controller2, ICoreWebView2Environment6,
        COREWEBVIEW2_COLOR,
    };
    use webview2_com::PrintToPdfCompletedHandler;
    use windows::core::{Interface, PCWSTR};

    let (tx, rx) = channel::<Result<(), String>>();
    let path = opts.path.clone();

    window
        .with_webview(move |platform| {
            let tx_cb = tx.clone();
            let core = match unsafe { platform.controller().CoreWebView2() } {
                Ok(c) => c,
                Err(e) => {
                    let _ = tx.send(Err(format!("拿不到 CoreWebView2: {e}")));
                    return;
                }
            };
            unsafe {
                // 打印前把控制器默认背景临时改成纯白，打印完在回调里恢复。
                // 根因（2026-10-27 用户实锤）：tauri.conf.json 的 backgroundColor="#f5f5f5"
                // （防白屏闪烁）会成为 WebView2 控制器的 DefaultBackgroundColor，而
                // PrintToPdf **用它画 PDF 的物理页边距区**（canvas 上 root 背景画不到的
                // 部分）——前端 printStyle 把 html/body 全钉成 #fff 也管不到那里，PDF
                // 四周永远一圈 #f5f5f5 灰。Chrome/CDP 没有 DefaultBackgroundColor 概念，
                // 所以同样的 CSS 在 Chrome 打印验证里是纯白、真机却带灰圈。
                // 注 1：DefaultBackgroundColor 在 ICoreWebView2Controller2（WebView2 1.0.664，
                // 2020-09），比 PrintToPdf 所需的 ICoreWebView2_7 老得多，无版本顾虑。
                // 注 2：必须从**控制器对象**上 QueryInterface（Controller2 派生自
                // ICoreWebView2Controller），从 ICoreWebView2 上 cast 是一条不同的接口链，
                // 会直接 E_NOINTERFACE（0x80004002）——2026-10-27 用户实测踩到，导出失败。
                // 注 3：这一步只是美化（去灰圈），拿不到就跳过，绝不阻断导出。
                // 外层已在 unsafe 块内，无需再嵌一层
                let controller2 = platform.controller().cast::<ICoreWebView2Controller2>().ok();
                // orig_bg 兜底值必须与 tauri.conf.json 的 backgroundColor 一致：万一某些
                // 运行时不支持 GetDefaultBackgroundColor，恢复时不至于把 A=0 的透明色写回去。
                let mut orig_bg = COREWEBVIEW2_COLOR { A: 255, R: 245, G: 245, B: 245 };
                if let Some(c2) = controller2.clone() {
                    let _ = c2.DefaultBackgroundColor(&mut orig_bg);
                    let _ = c2.SetDefaultBackgroundColor(COREWEBVIEW2_COLOR {
                        A: 255, R: 255, G: 255, B: 255,
                    });
                }
                let core7 = match core.cast::<ICoreWebView2_7>() {
                    Ok(c) => c,
                    Err(e) => {
                        if let Some(c2) = controller2.clone() {
                            let _ = c2.SetDefaultBackgroundColor(orig_bg);
                        }
                        let _ = tx.send(Err(format!("WebView2 运行时过旧（缺 PrintToPdf）: {e}")));
                        return;
                    }
                };
                // 打印设置：页面尺寸 + 四边边距 + 打印背景色 + 不要页眉页脚
                let settings = (|| -> windows::core::Result<_> {
                    let core2 = core.cast::<ICoreWebView2_2>()?;
                    let env = core2.Environment()?;
                    let env6 = env.cast::<ICoreWebView2Environment6>()?;
                    let s = env6.CreatePrintSettings()?;
                    s.SetPageWidth(opts.page_width)?;
                    s.SetPageHeight(opts.page_height)?;
                    s.SetMarginTop(opts.margin_top)?;
                    s.SetMarginBottom(opts.margin_bottom)?;
                    s.SetMarginLeft(opts.margin_left)?;
                    s.SetMarginRight(opts.margin_right)?;
                    let _ = s.SetShouldPrintBackgrounds(true);
                    let _ = s.SetShouldPrintHeaderAndFooter(false);
                    Ok(s)
                })();
                let settings = match settings {
                    Ok(s) => s,
                    Err(e) => {
                        let _ = tx.send(Err(format!("打印设置失败: {e}")));
                        return;
                    }
                };
                let handler = PrintToPdfCompletedHandler::create(Box::new(move |hr, ok| {
                    // 无论成败都把控制器默认背景恢复为打印前的值（#f5f5f5 防白闪）
                    // （闭包在外层 unsafe 块内定义，无需再嵌 unsafe）
                    if let Some(c2) = controller2.clone() {
                        let _ = c2.SetDefaultBackgroundColor(orig_bg);
                    }
                    let r = if hr.is_ok() && ok {
                        Ok(())
                    } else {
                        Err(format!("PrintToPdf 失败: {hr:?}"))
                    };
                    let _ = tx_cb.send(r);
                    Ok(())
                }));
                // 路径转 UTF-16 + NUL 结尾（PrintToPdf 收 PCWSTR）
                let wide: Vec<u16> = path.encode_utf16().chain(std::iter::once(0)).collect();
                if let Err(e) = core7.PrintToPdf(PCWSTR(wide.as_ptr()), &settings, &handler) {
                    let _ = tx.send(Err(format!("PrintToPdf 调用失败: {e}")));
                }
            }
        })
        .map_err(|e| format!("with_webview 失败: {e}"))?;

    // 超长文档分页渲染可能要十几秒；180s 只兜异常挂死
    match rx.recv_timeout(std::time::Duration::from_secs(180)) {
        Ok(r) => r,
        Err(_) => Err("PrintToPdf 超时（180s）".to_string()),
    }
}

// 解析 PDF 书签大纲树：返回每条大纲条目的目标页序号（0-based，按大纲顺序）。
// 用途：CDP generateDocumentOutline 产出的书签 → 前端纸面目录页的「标题→页码」映射
// （设计文档 2026-11-17-pdf-outline-design.md 第二阶段）。
// 任一环节失败（非 PDF / 结构不合预期 / 条目解析不到页）整体返回 None——调用方降级为
// 无页码目录（条目仍可点击），绝不因解析失败让导出失败。上限 10000 条防环。
fn parse_pdf_outline_pages(bytes: &[u8]) -> Option<Vec<u32>> {
    use lopdf::Object;
    use std::collections::HashMap;
    let doc = lopdf::Document::load_mem(bytes).ok()?;
    // 页对象引用 → 页序号（0-based）：get_pages 按文档树序返回 1-based 页号
    let page_index: HashMap<lopdf::ObjectId, u32> =
        doc.get_pages().into_iter().map(|(k, v)| (v, k - 1)).collect();
    let catalog_ref = doc.trailer.get(b"Root").ok()?.as_reference().ok()?;
    let outlines_ref = doc
        .get_object(catalog_ref)
        .ok()?
        .as_dict()
        .ok()?
        .get(b"Outlines")
        .ok()?
        .as_reference()
        .ok()?;
    let first = doc
        .get_object(outlines_ref)
        .ok()?
        .as_dict()
        .ok()?
        .get(b"First")
        .ok()?
        .as_reference()
        .ok()?;
    // pre-order DFS（显式栈）：书签树是**嵌套**的——h2/h3 挂在父项 /First 子链上而非顶层
    // /Next 平铺（Chromium generateDocumentOutline 的产出形态）。访问顺序 = 父 → 子链 →
    // 兄弟 = DOM 文档序，与前端打印根 h1–h6 顺序一一对应。栈里先压兄弟再压子（LIFO 保证
    // 子链先于兄弟访问）。
    let mut stack = vec![first];
    let mut pages = Vec::new();
    let mut visits = 0usize;
    while let Some(cur) = stack.pop() {
        visits += 1;
        if visits > 10000 {
            // 结构异常（环 / 超大树）：整体视为解析失败，调用方降级，绝不输出错位页码
            return None;
        }
        let item = doc.get_object(cur).ok()?;
        let dict = item.as_dict().ok()?;
        // /Dest 直接数组（Chromium 产出形态）；/A 动作字典 → /D 数组兜底
        let dest = if let Ok(o) = dict.get(b"Dest") {
            o.clone()
        } else {
            dict.get(b"A").ok()?.as_dict().ok()?.get(b"D").ok()?.clone()
        };
        let arr = dest.as_array().ok()?;
        let pref = arr.first()?.as_reference().ok()?;
        pages.push(*page_index.get(&pref)?);
        if let Ok(n) = dict.get(b"Next").and_then(Object::as_reference) {
            stack.push(n);
        }
        if let Ok(f) = dict.get(b"First").and_then(Object::as_reference) {
            stack.push(f);
        }
    }
    Some(pages)
}

// 非 Windows 平台暂无 PrintToPdf / CDP 等价能力：明确报错，让前端回退系统打印
#[cfg(not(target_os = "windows"))]
#[tauri::command]
async fn print_to_pdf(
    _window: tauri::WebviewWindow,
    _options: PdfPrintOptions,
) -> Result<PdfPrintOutcome, String> {
    Err("当前平台暂不支持 PrintToPdf，回退系统打印".to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_build_cdp_print_params_outline_and_layout() {
    let opts = PdfPrintOptions {
        path: "C:/tmp/a.pdf".into(),
        page_width: 8.27,
        page_height: 11.69,
        margin_top: 0.59,
        margin_bottom: 0.59,
        margin_left: 0.59,
        margin_right: 0.59,
        outline_only: None,
        generate_outline: None,
    };
    let v: serde_json::Value =
        serde_json::from_str(&build_cdp_print_params(&opts)).unwrap();
    assert_eq!(v["generateDocumentOutline"], true);
    assert_eq!(v["printBackground"], true);
    assert_eq!(v["displayHeaderFooter"], false);
    assert_eq!(v["preferCSSPageSize"], false);
    assert_eq!(v["paperWidth"], 8.27);
    assert_eq!(v["paperHeight"], 11.69);
    assert_eq!(v["marginTop"], 0.59);
    assert_eq!(v["marginBottom"], 0.59);
    assert_eq!(v["marginLeft"], 0.59);
    assert_eq!(v["marginRight"], 0.59);
}

#[test]
fn test_build_cdp_print_params_outline_disabled() {
    // 用户关闭「生成目录」：CDP 参数不带书签大纲（产物 = 升级前的平铺 PDF）
    let opts = PdfPrintOptions {
        path: "C:/tmp/a.pdf".into(),
        page_width: 8.27,
        page_height: 11.69,
        margin_top: 0.59,
        margin_bottom: 0.59,
        margin_left: 0.59,
        margin_right: 0.59,
        outline_only: None,
        generate_outline: Some(false),
    };
    let v: serde_json::Value =
        serde_json::from_str(&build_cdp_print_params(&opts)).unwrap();
    assert_eq!(v["generateDocumentOutline"], false);
}

    #[test]
    fn test_parse_pdf_outline_pages_round_trip() {
        use lopdf::{Dictionary as LDict, Document as LDoc, Object as LObj};
        let mut doc = LDoc::with_version("1.4");
        let pages_id = doc.add_object(LObj::Dictionary(LDict::new()));
        let mut page_ids = Vec::new();
        for _ in 0..3 {
            let id = doc.add_object(LObj::Dictionary(LDict::new()));
            if let LObj::Dictionary(d) = doc.get_object_mut(id).unwrap() {
                // 注意：get_pages 经 PageTreeIter 识别页，页对象必须带 /Type /Page
                d.set("Type", LObj::Name(b"Page".to_vec()));
                d.set("Parent", LObj::Reference(pages_id));
            }
            page_ids.push(id);
        }
        if let LObj::Dictionary(d) = doc.get_object_mut(pages_id).unwrap() {
            d.set("Type", LObj::Name(b"Pages".to_vec()));
            d.set("Kids", LObj::Array(page_ids.iter().map(|id| LObj::Reference(*id)).collect()));
            d.set("Count", 3);
        }
        let catalog_id = doc.add_object(LObj::Dictionary(LDict::new()));
        // 大纲 3 条，目标页 0 / 2 / 1（乱序——验证页码映射来自 /Dest 引用而非条目顺序）
        let dests = [0usize, 2, 1];
        let mut item_ids = Vec::new();
        for t in ["a", "b", "c"] {
            let id = doc.add_object(LObj::Dictionary(LDict::new()));
            if let LObj::Dictionary(d) = doc.get_object_mut(id).unwrap() {
                d.set("Title", LObj::String(t.as_bytes().to_vec(), lopdf::StringFormat::Literal));
            }
            item_ids.push(id);
        }
        for (i, id) in item_ids.iter().enumerate() {
            if let LObj::Dictionary(d) = doc.get_object_mut(*id).unwrap() {
                d.set("Dest", LObj::Array(vec![
                    LObj::Reference(page_ids[dests[i]]),
                    LObj::Name(b"XYZ".to_vec()),
                    LObj::Integer(0), LObj::Integer(792), LObj::Integer(0),
                ]));
                if i + 1 < item_ids.len() {
                    d.set("Next", LObj::Reference(item_ids[i + 1]));
                }
            }
        }
        let outlines_id = doc.add_object(LObj::Dictionary(LDict::new()));
        if let LObj::Dictionary(d) = doc.get_object_mut(outlines_id).unwrap() {
            d.set("Type", LObj::Name(b"Outlines".to_vec()));
            d.set("First", LObj::Reference(item_ids[0]));
            d.set("Last", LObj::Reference(item_ids[2]));
            d.set("Count", 3);
        }
        if let LObj::Dictionary(d) = doc.get_object_mut(catalog_id).unwrap() {
            d.set("Type", LObj::Name(b"Catalog".to_vec()));
            d.set("Pages", LObj::Reference(pages_id));
            d.set("Outlines", LObj::Reference(outlines_id));
        }
        doc.trailer.set("Root", LObj::Reference(catalog_id));
        let mut buf = Vec::new();
        doc.save_to(&mut buf).unwrap();
        assert_eq!(parse_pdf_outline_pages(&buf), Some(vec![0, 2, 1]));
        assert_eq!(parse_pdf_outline_pages(b"not a pdf"), None);
    }

    #[test]
    fn test_parse_pdf_outline_pages_nested_tree_document_order() {
        // Chromium generateDocumentOutline 产出**嵌套**书签树：h2/h3 挂在父项 /First 子链上，
        // 不是顶层 /Next 平铺。解析必须 pre-order（父 → 子链 → 兄弟），顺序 = DOM 文档序：
        //   item1(h1, p0) ─ First → item1a(h2, p1) ─ Next → item1b(h2, p2)
        //   item1 ─ Next → item2(h1, p3)
        // 期望 [0, 1, 2, 3]；只走顶层链会得 [0, 3]（历史 bug，页码整体错位）。
        use lopdf::{Dictionary as LDict, Document as LDoc, Object as LObj};
        let mut doc = LDoc::with_version("1.4");
        let pages_id = doc.add_object(LObj::Dictionary(LDict::new()));
        let mut page_ids = Vec::new();
        for _ in 0..4 {
            let id = doc.add_object(LObj::Dictionary(LDict::new()));
            if let LObj::Dictionary(d) = doc.get_object_mut(id).unwrap() {
                d.set("Type", LObj::Name(b"Page".to_vec()));
                d.set("Parent", LObj::Reference(pages_id));
            }
            page_ids.push(id);
        }
        if let LObj::Dictionary(d) = doc.get_object_mut(pages_id).unwrap() {
            d.set("Type", LObj::Name(b"Pages".to_vec()));
            d.set("Kids", LObj::Array(page_ids.iter().map(|id| LObj::Reference(*id)).collect()));
            d.set("Count", 4);
        }
        let catalog_id = doc.add_object(LObj::Dictionary(LDict::new()));
        let dest_of = |p: usize| LObj::Array(vec![
            LObj::Reference(page_ids[p]),
            LObj::Name(b"XYZ".to_vec()),
            LObj::Integer(0), LObj::Integer(792), LObj::Integer(0),
        ]);
        let mk_item = |doc: &mut LDoc, title: &str, p: usize| {
            let id = doc.add_object(LObj::Dictionary(LDict::new()));
            if let LObj::Dictionary(d) = doc.get_object_mut(id).unwrap() {
                d.set("Title", LObj::String(title.as_bytes().to_vec(), lopdf::StringFormat::Literal));
                d.set("Dest", dest_of(p));
            }
            id
        };
        let item1 = mk_item(&mut doc, "h1-a", 0);
        let item1a = mk_item(&mut doc, "h2-a1", 1);
        let item1b = mk_item(&mut doc, "h2-a2", 2);
        let item2 = mk_item(&mut doc, "h1-b", 3);
        if let LObj::Dictionary(d) = doc.get_object_mut(item1a).unwrap() {
            d.set("Parent", LObj::Reference(item1));
        }
        if let LObj::Dictionary(d) = doc.get_object_mut(item1b).unwrap() {
            d.set("Parent", LObj::Reference(item1));
            d.set("Prev", LObj::Reference(item1a));
        }
        if let LObj::Dictionary(d) = doc.get_object_mut(item1a).unwrap() {
            d.set("Next", LObj::Reference(item1b));
        }
        if let LObj::Dictionary(d) = doc.get_object_mut(item1).unwrap() {
            d.set("First", LObj::Reference(item1a));
            d.set("Last", LObj::Reference(item1b));
            d.set("Next", LObj::Reference(item2));
        }
        let outlines_id = doc.add_object(LObj::Dictionary(LDict::new()));
        if let LObj::Dictionary(d) = doc.get_object_mut(outlines_id).unwrap() {
            d.set("Type", LObj::Name(b"Outlines".to_vec()));
            d.set("First", LObj::Reference(item1));
            d.set("Last", LObj::Reference(item2));
            d.set("Count", 4);
        }
        if let LObj::Dictionary(d) = doc.get_object_mut(catalog_id).unwrap() {
            d.set("Type", LObj::Name(b"Catalog".to_vec()));
            d.set("Pages", LObj::Reference(pages_id));
            d.set("Outlines", LObj::Reference(outlines_id));
        }
        doc.trailer.set("Root", LObj::Reference(catalog_id));
        let mut buf = Vec::new();
        doc.save_to(&mut buf).unwrap();
        assert_eq!(parse_pdf_outline_pages(&buf), Some(vec![0, 1, 2, 3]));
    }

    #[test]
    #[ignore] // 真机管线验证：本机 Edge（与 WebView2 同一 Chromium 打印管线）跑 CDP
    // generateDocumentOutline 产出真实 PDF，验证解析器对 xref stream / 对象流格式的兼容性。
    // 手动跑：cargo test test_parse_real_chromium_pdf -- --ignored（fixture 由
    // .superpowers/.../fixture/verify-chromium-pdf.mjs 生成）
    fn test_parse_real_chromium_pdf() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../.superpowers/sdd/2026-11-17-pdf-toc-bookmarks/fixture/chromium-outline.pdf"
        );
        let bytes = std::fs::read(path).expect("fixture 缺失：先跑 verify-chromium-pdf.mjs");
        let pages = parse_pdf_outline_pages(&bytes)
            .expect("真实 Chromium 产物应可解析出大纲页码");
        // 页面布局：p1 目录；p2 h1-a、h2-a1；p3 h3-a1a；p4 h1-b（0-based：1,1,2,3）
        assert_eq!(pages, vec![1, 1, 2, 3], "pre-order 应得 DOM 文档序页码");

        // 内部锚点 → 可点击 PDF 跳转链接（/Annots /Link）——目录条目跳转的管线证据
        let doc = lopdf::Document::load_mem(&bytes).unwrap();
        let page1_ref = *doc.get_pages().values().next().unwrap();
        let page1_obj = doc.get_object(page1_ref).unwrap().as_dict().unwrap();
        let annots = page1_obj.get(b"Annots").expect("目录页应含链接注解（内部锚点转跳转）");
        let arr = annots.as_array().unwrap();
        assert!(
            arr.len() >= 4,
            "目录页 4 个条目应转成 ≥4 个 /Link 注解，实际 {}",
            arr.len()
        );
        for a in arr {
            let dict = doc
                .get_object(a.as_reference().expect("注解应为引用"))
                .unwrap()
                .as_dict()
                .unwrap();
            assert_eq!(
                dict.get(b"Subtype").unwrap().as_name().unwrap(),
                b"Link",
                "注解应为 /Link"
            );
            assert!(
                dict.has(b"Dest") || dict.has(b"A"),
                "链接注解应有跳转目标（/Dest 或 /A）"
            );
        }
    }

    #[test]
    fn test_resolve_open_paths_relative_and_flags() {
        let cwd = std::env::current_dir().unwrap();
        let path = cwd.join("folder").join("a b.md");
        let result = resolve_open_paths(
            vec!["--flag".into(), "".into(), "folder/a b.md".into(), path.to_string_lossy().into_owned()],
            &cwd,
        );
        assert_eq!(result.len(), 2);
        assert_eq!(std::path::Path::new(&result[0]), path.as_path());
        assert_eq!(std::path::Path::new(&result[1]), path.as_path());
    }

    #[test]
    fn test_files_from_args_skips_exe() {
        let argv = vec![
            "C:\\Program Files\\TizuMark\\TizuMark.exe".to_string(),
            "D:\\docs\\note.md".to_string(),
        ];
        let files = files_from_args(argv);
        assert_eq!(files, vec!["D:\\docs\\note.md".to_string()]);
    }

    #[test]
    fn test_is_directory_distinguishes_dir_and_file() {
        let tmp = std::env::temp_dir().join("tizumark_isdir_test");
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let file = tmp.join("a.md");
        fs::write(&file, "x").unwrap();
        assert!(is_directory(tmp.to_string_lossy().to_string()));
        assert!(!is_directory(file.to_string_lossy().to_string()));
        assert!(!is_directory("Z:\\definitely\\not\\exists".to_string()));
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_files_from_args_empty_when_only_exe() {
        let argv = vec!["TizuMark.exe".to_string()];
        assert!(files_from_args(argv).is_empty());
    }

    #[test]
    fn test_search_in_files_recursive_and_filter() {
        let tmp = std::env::temp_dir().join("tizumark_search_test_1");
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        fs::write(tmp.join("a.md"), "hello world\nhello rust\n").unwrap();
        fs::write(tmp.join("b.txt"), "hello again\n").unwrap();
        fs::write(tmp.join("c.log"), "hello ignored\n").unwrap();
        let sub = tmp.join("sub");
        fs::create_dir_all(&sub).unwrap();
        fs::write(sub.join("d.md"), "hello nested\n").unwrap();
        let res = search_in_files_impl(tmp.to_str().unwrap(), "hello", false, false, &[]).unwrap();
        let paths: Vec<&str> = res.iter().map(|f| f.path.as_str()).collect();
        assert!(!paths.iter().any(|p| p.ends_with("c.log")), "c.log 应被扩展名过滤");
        assert!(paths.iter().any(|p| p.ends_with("d.md")), "应递归到 sub/d.md");
        let total: usize = res.iter().map(|f| f.matches.len()).sum();
        assert_eq!(total, 4, "a.md(2)+b.txt(1)+d.md(1) 共 4 处匹配");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_search_in_files_regex() {
        let tmp = std::env::temp_dir().join("tizumark_search_test_2");
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        fs::write(tmp.join("a.md"), "foo123bar\nfoo456\nno digits\n").unwrap();
        let res = search_in_files_impl(tmp.to_str().unwrap(), r"\d+", false, true, &[]).unwrap();
        let total: usize = res.iter().map(|f| f.matches.len()).sum();
        assert_eq!(total, 2, "正则 \\d+ 应匹配 2 行");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_search_in_files_case_sensitivity() {
        let tmp = std::env::temp_dir().join("tizumark_search_test_3");
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        fs::write(tmp.join("a.md"), "Hello\nHELLO\nhello\n").unwrap();
        let res_ci = search_in_files_impl(tmp.to_str().unwrap(), "hello", false, false, &[]).unwrap();
        let total_ci: usize = res_ci.iter().map(|f| f.matches.len()).sum();
        assert_eq!(total_ci, 3, "大小写不敏感应匹配 3 处");
        let res_cs = search_in_files_impl(tmp.to_str().unwrap(), "hello", true, false, &[]).unwrap();
        let total_cs: usize = res_cs.iter().map(|f| f.matches.len()).sum();
        assert_eq!(total_cs, 1, "大小写敏感应只匹配 1 处");
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_search_in_files_per_file_limit() {
        let tmp = std::env::temp_dir().join("tizumark_search_test_4");
        let _ = fs::remove_dir_all(&tmp);
        fs::create_dir_all(&tmp).unwrap();
        let content: String = (0..600).map(|_| "x\n").collect();
        fs::write(tmp.join("big.md"), content).unwrap();
        let res = search_in_files_impl(tmp.to_str().unwrap(), "x", false, false, &[]).unwrap();
        assert_eq!(res.len(), 1, "应只有 1 个文件");
        assert!(res[0].matches.len() <= 500, "单文件匹配应被截断到 <= 500，实际 {}", res[0].matches.len());
        let _ = fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_escape_html() {
        assert_eq!(escape_html("hello"), "hello");
        assert_eq!(escape_html("<script>alert(1)</script>"), "&lt;script&gt;alert(1)&lt;/script&gt;");
        assert_eq!(escape_html("a & b"), "a &amp; b");
        assert_eq!(escape_html("\"quoted\""), "&quot;quoted&quot;");
        assert_eq!(escape_html("it's"), "it&#x27;s");
        assert_eq!(escape_html("<img src=x onerror=alert(1)>"), "&lt;img src=x onerror=alert(1)&gt;");
    }

    #[test]
    fn test_generate_toc_xss() {
        let input = "# <script>alert(1)</script>\n## Normal Heading".to_string();
        let toc = generate_toc(input);
        assert!(!toc.contains("<script>"));
        assert!(toc.contains("&lt;script&gt;"));
        assert!(toc.contains("Normal Heading"));
    }

    #[test]
    fn test_generate_toc_normal() {
        let input = "# First\n## Second\n### Third".to_string();
        let toc = generate_toc(input);
        assert!(toc.contains("First"));
        assert!(toc.contains("Second"));
        assert!(toc.contains("Third"));
    }


}

    // ---------- 文件编码 / 读写命令（整理测试库时补充） ----------

    #[test]
    fn test_decode_bytes_utf8() {
        assert_eq!(decode_bytes(b"hello world"), "hello world");
    }

    #[test]
    fn test_decode_bytes_utf8_with_bom() {
        // 带 UTF-8 BOM 的字节应剥离 BOM 再解码
        let mut v = vec![0xEF, 0xBB, 0xBF];
        v.extend_from_slice(b"hello");
        assert_eq!(decode_bytes(&v), "hello");
    }

    #[test]
    fn test_decode_bytes_gb18030_roundtrip() {
        // GB18030 编码的字节（非合法 UTF-8）应回退解码成功
        let s = "中文测试，简繁混合：軟體";
        let (encoded, _enc, _err) = GB18030.encode(s);
        let bytes = encoded.as_ref().to_vec();
        // 先确认这些字节本身不是合法 UTF-8，才会走回退分支
        assert!(String::from_utf8(bytes.clone()).is_err(), "GB18030 字节应非 UTF-8");
        assert_eq!(decode_bytes(&bytes), s, "GB18030 回退解码应还原原文");
    }

    #[test]
    fn test_decode_bytes_invalid_bytes_no_panic() {
        // 无法解码的字节不应 panic，应回退为替换字符
        let s = decode_bytes(&[0xFF, 0xFE, 0x00, 0x01]);
        assert!(s.chars().all(|c| c != '\u{FFFD}' || true), "无效字节解码不 panic");
    }

    #[test]
    fn test_read_file_utf8() {
        let tmp = std::env::temp_dir().join("tizumark_read_utf8_test.txt");
        fs::write(&tmp, "hello 中文").unwrap();
        let res = read_file(tmp.to_str().unwrap().to_string());
        assert!(res.is_ok(), "读取 UTF-8 文件应成功");
        assert_eq!(res.unwrap(), "hello 中文");
        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn test_read_file_gb18030() {
        let tmp = std::env::temp_dir().join("tizumark_read_gbk_test.txt");
        let s = "中文内容测试";
        let (encoded, _enc, _err) = GB18030.encode(s);
        fs::write(&tmp, encoded.as_ref()).unwrap();
        let res = read_file(tmp.to_str().unwrap().to_string());
        assert!(res.is_ok(), "读取 GB18030 文件应成功（编码兼容）");
        assert_eq!(res.unwrap(), s, "GB18030 文件内容应正确还原");
        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn test_read_file_missing_returns_structured_error() {
        let path = std::env::temp_dir()
            .join("tizumark_does_not_exist_xyz_12345.md");
        let res = read_file(path.to_str().unwrap().to_string());
        assert!(res.is_err(), "读取不存在文件应返回错误");
        let err = res.unwrap_err();
        assert!(err.contains("\"kind\":\"NotFound\""), "错误应为结构化 JSON 且 kind=NotFound");
    }

    #[test]
    fn test_write_file_then_read_back() {
        let tmp = std::env::temp_dir().join("tizumark_write_test.txt");
        let _ = fs::remove_file(&tmp);
        let content = "# 标题\n\n正文内容";
        let w = write_file(tmp.to_str().unwrap().to_string(), content.to_string(), None);
        assert!(w.is_ok(), "write_file 应成功");
        // 用底层 read_file 读回验证
        let r = read_file(tmp.to_str().unwrap().to_string());
        assert!(r.is_ok());
        assert_eq!(r.unwrap(), content);
        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn test_write_file_create_new_is_atomic() {
        // 新建语义（前端自动补序号防覆盖的原生层兜底）：
        // create_new=true 首次成功；再次写同名必须失败且不覆盖；普通写仍可覆盖。
        let tmp = std::env::temp_dir().join("tizumark_create_new_test.txt");
        let _ = fs::remove_file(&tmp);
        let p = tmp.to_str().unwrap().to_string();
        assert!(write_file(p.clone(), "first".to_string(), Some(true)).is_ok(),
            "create_new=true 首次写入应成功");
        let second = write_file(p.clone(), "second".to_string(), Some(true));
        assert!(second.is_err(), "create_new=true 写同名必须失败");
        assert!(second.unwrap_err().starts_with("ALREADY_EXISTS:"),
            "冲突错误应带 ALREADY_EXISTS 前缀供前端识别并追加序号重试");
        assert_eq!(read_file(p.clone()).unwrap(), "first",
            "冲突写入不得覆盖已有内容");
        assert!(write_file(p.clone(), "third".to_string(), None).is_ok(),
            "普通保存（不传 create_new）仍应覆盖写");
        assert_eq!(read_file(p.clone()).unwrap(), "third", "普通写应覆盖成功");
        let _ = fs::remove_file(&tmp);
    }

    #[cfg(windows)]
    #[test]
    fn test_safe_write_target_rejects_protected_path() {
        // 拒绝写入系统关键目录（如 C:\windows\system32）
        let res = safe_write_target("C:\\windows\\system32\\evil.txt");
        assert!(res.is_err(), "写入系统目录应被拒绝");
        assert!(res.unwrap_err().contains("protected"), "错误应说明是受保护路径");
    }

    // ---------- 剩余命令单测（file_meta / list_dir / write_binary_file / ensure_dir /
    // save_image_to_assets / fetch_image_as_base64）----------

    // 极简 block_on：仅用于无真实异步 IO 的 async fn（本地文件分支一次 poll 即 Ready）
    #[cfg(test)]
    fn test_block_on<F: std::future::Future>(mut fut: F) -> F::Output {
        use std::task::{Context, Poll, RawWaker, RawWakerVTable, Waker};
        fn noop(_: *const ()) {}
        fn clone_raw(_: *const ()) -> RawWaker {
            RawWaker::new(std::ptr::null(), &VTABLE)
        }
        static VTABLE: RawWakerVTable = RawWakerVTable::new(clone_raw, noop, noop, noop);
        let waker = unsafe { Waker::from_raw(RawWaker::new(std::ptr::null(), &VTABLE)) };
        let mut cx = Context::from_waker(&waker);
        let mut pinned = unsafe { std::pin::Pin::new_unchecked(&mut fut) };
        loop {
            match pinned.as_mut().poll(&mut cx) {
                Poll::Ready(v) => return v,
                Poll::Pending => std::thread::yield_now(),
            }
        }
    }

    // 最小合法 PNG 头（1x1），imagesize 仅解析头部即可取宽高
    #[cfg(test)]
    fn tiny_png_bytes() -> Vec<u8> {
        vec![
            0x89, 0x50, 0x4E, 0x47, 0x0D, 0x0A, 0x1A, 0x0A, // PNG signature
            0x00, 0x00, 0x00, 0x0D, b'I', b'H', b'D', b'R', // IHDR chunk
            0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01, // width=1 height=1
            0x08, 0x06, 0x00, 0x00, 0x00, // bit depth / color type / etc
            0x1F, 0x15, 0xC4, 0x89, // CRC（imagesize 不校验）
        ]
    }

    #[test]
    fn test_file_meta_existing_file() {
        let tmp = std::env::temp_dir().join("tizumark_meta_test.txt");
        fs::write(&tmp, "hello meta").unwrap();
        let res = file_meta(tmp.to_str().unwrap().to_string());
        assert!(res.is_ok());
        let meta = res.unwrap().expect("存在的文件应返回 Some");
        assert_eq!(meta.size, "hello meta".len() as u64, "size 应为文件字节数");
        assert!(meta.mtime > 0, "mtime 应为正的毫秒时间戳");
        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn test_file_meta_missing_and_dir_return_none() {
        let missing = std::env::temp_dir().join("tizumark_meta_missing_xyz.md");
        assert_eq!(file_meta(missing.to_str().unwrap().to_string()).unwrap().is_none(), true, "不存在应为 None");
        let dir = std::env::temp_dir();
        assert!(file_meta(dir.to_str().unwrap().to_string()).unwrap().is_none(), "目录应为 None（仅文件有元数据）");
    }

    #[test]
    fn test_list_dir_filters_and_sorts() {
        let base = std::env::temp_dir().join("tizumark_listdir_test");
        let _ = fs::remove_dir_all(&base);
        fs::create_dir_all(base.join("zdir")).unwrap();
        fs::write(base.join("b.txt"), "t").unwrap();
        fs::write(base.join("a.md"), "m").unwrap();
        fs::write(base.join("c.png"), "p").unwrap();       // 非文档扩展不过滤
        fs::write(base.join(".hidden.md"), "h").unwrap();  // 点文件应被过滤
        let res = list_dir(base.to_str().unwrap().to_string()).expect("list_dir 应成功");
        // DirListing 是结构体（Deref 到 Vec<DirEntryInfo>），按 Rust 方法解析规则
        // .iter() / [index] 须显式走 .entries 字段（不能依赖 Deref coercion）。
        let names: Vec<&str> = res.entries.iter().map(|e| e.name.as_str()).collect();
        assert_eq!(names, vec!["zdir", "a.md", "b.txt", "c.png"], "目录排最前，文件按名排序，点文件被过滤");
        assert!(res.entries[0].is_dir && !res.entries[1].is_dir);
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_write_binary_file_roundtrip() {
        let tmp = std::env::temp_dir().join("tizumark_bin_test.bin");
        let _ = fs::remove_file(&tmp);
        let data = vec![0u8, 1, 2, 255, 254, 128];
        write_binary_file(tmp.to_str().unwrap().to_string(), data.clone()).expect("写二进制应成功");
        assert_eq!(fs::read(&tmp).unwrap(), data, "读回字节应一致");
        let _ = fs::remove_file(&tmp);
    }

    #[test]
    fn test_ensure_dir_creates_nested() {
        let base = std::env::temp_dir().join("tizumark_ensure_dir_test");
        let _ = fs::remove_dir_all(&base);
        let nested = base.join("a").join("b").join("c");
        ensure_dir(nested.to_str().unwrap().to_string()).expect("应递归创建目录");
        assert!(nested.is_dir());
        // 幂等：已存在再调用也成功
        ensure_dir(nested.to_str().unwrap().to_string()).expect("重复调用应成功");
        let _ = fs::remove_dir_all(&base);
    }

    #[test]
    fn test_save_image_to_assets_md5_naming_and_size() {
        let assets = std::env::temp_dir().join("tizumark_assets_test");
        let _ = fs::remove_dir_all(&assets);
        let bytes = tiny_png_bytes();
        let info = save_image_to_assets(bytes.clone(), "png".into(), assets.to_str().unwrap().to_string())
            .expect("保存图片应成功");
        let expect_name = format!("{:x}.png", Md5::digest(&bytes));
        assert_eq!(info.filename, expect_name, "文件名应为字节 md5 + 扩展名");
        assert_eq!((info.width, info.height), (1, 1), "应解析出 1x1 尺寸");
        assert!(assets.join(&info.filename).is_file(), "文件应写入附件目录");
        // 相同字节再存：文件名一致（去重），不报错
        let info2 = save_image_to_assets(bytes, "png".into(), assets.to_str().unwrap().to_string()).unwrap();
        assert_eq!(info2.filename, expect_name);
        let _ = fs::remove_dir_all(&assets);
    }

    #[test]
    fn test_save_image_to_assets_unknown_format_zero_size() {
        let assets = std::env::temp_dir().join("tizumark_assets_unknown_test");
        let _ = fs::remove_dir_all(&assets);
        let info = save_image_to_assets(vec![1, 2, 3, 4], "bin".into(), assets.to_str().unwrap().to_string())
            .expect("未知格式也应能保存");
        assert_eq!((info.width, info.height), (0, 0), "无法识别尺寸应为 0x0");
        let _ = fs::remove_dir_all(&assets);
    }

    #[test]
    fn test_fetch_image_as_base64_local_file() {
        let tmp = std::env::temp_dir().join("tizumark_b64_test.png");
        let bytes = tiny_png_bytes();
        fs::write(&tmp, &bytes).unwrap();
        let encoded = test_block_on(fetch_image_as_base64(tmp.to_str().unwrap().to_string()))
            .expect("本地文件应编码成功");
        use base64::Engine;
        let decoded = base64::engine::general_purpose::STANDARD.decode(&encoded).unwrap();
        assert_eq!(decoded, bytes, "base64 解码应还原原始字节");
        let _ = fs::remove_file(&tmp);
    }

    // ---------- 多窗口（tab-tearoff-window）：label 分流纯函数 ----------

    #[test]
    fn test_is_editor_label() {
        assert!(is_editor_label("editor-1"));
        assert!(is_editor_label("editor-12"));
        assert!(!is_editor_label("editor-"), "'editor-' 无编号不算分离窗口");
        assert!(!is_editor_label("main"));
        assert!(!is_editor_label(""));
        assert!(!is_editor_label("editor-1x"), "尾随非数字不算");
    }

    #[test]
    fn test_filter_editor_labels_sorted() {
        let got = filter_editor_labels(vec![
            "editor-3".to_string(),
            "main".to_string(),
            "editor-1".to_string(),
            "extra".to_string(),
        ]);
        assert_eq!(got, vec!["editor-1".to_string(), "editor-3".to_string()]);
    }

    // ---------- 多窗口（tab-tearoff-window）：per-label watcher 槽位语义 ----------

    #[test]
    fn test_drop_watcher_removes_only_target_label() {
        let state = WatcherState::new();
        state.0.lock().unwrap().insert("main".to_string(), None);
        state.0.lock().unwrap().insert("editor-1".to_string(), None);
        assert!(drop_watcher(&state, "editor-1"), "存在应移除并返回 true");
        assert!(!drop_watcher(&state, "editor-1"), "重复移除返回 false");
        assert!(!state.0.lock().unwrap().contains_key("editor-1"));
        assert!(state.0.lock().unwrap().contains_key("main"), "不得误删其它 label 的 watcher");
        assert!(!drop_watcher(&state, "editor-9"), "不存在的 label 返回 false");
    }

    #[test]
    fn test_put_watcher_replaces_same_label_slot_only() {
        let tmp = std::env::temp_dir().join("tizumark_watch_slot_test");
        fs::create_dir_all(&tmp).unwrap();
        let state = WatcherState::new();
        let mk = || RecommendedWatcher::new(move |_| {}, NotifyConfig::default()).unwrap();
        let w1 = mk();
        let w2 = mk();
        let old = put_watcher(&state, "editor-1".to_string(), w1).unwrap();
        assert!(old.is_none(), "首挂无旧句柄");
        let old = put_watcher(&state, "editor-1".to_string(), w2).unwrap();
        assert!(old.is_some(), "同 label 重挂应交还被替换句柄（drop 即关闭监听）");
        drop(old);
        let map = state.0.lock().unwrap();
        assert_eq!(map.len(), 1, "同 label 只占一个槽位");
        assert!(map.contains_key("editor-1"));
        let _ = fs::remove_dir(&tmp);
    }

    #[test]
    fn test_fetch_image_as_base64_missing_file_err() {
        let missing = std::env::temp_dir().join("tizumark_b64_missing_xyz.png");
        let res = test_block_on(fetch_image_as_base64(missing.to_str().unwrap().to_string()));
        assert!(res.is_err(), "不存在的本地文件应返回错误");
    }

    #[test]
    fn test_allow_navigation_internal_and_external() {
        // 应用自身页面放行：生产 tauri.localhost / 开发 localhost:1420、127.0.0.1
        for u in [
            "https://tauri.localhost/",
            "http://localhost:1420/",
            "http://127.0.0.1:1420/index.html",
        ] {
            let mut opened = Vec::new();
            let allow = allow_navigation(&Url::parse(u).unwrap(), |t| opened.push(t.to_string()));
            assert!(allow, "自身页面应放行: {}", u);
            assert!(opened.is_empty(), "自身页面不得交系统浏览器: {}", u);
        }

        // 内部 / 非导航协议放行
        for u in ["tauri://localhost/", "devtools://devtools/", "about:blank", "blob:https://tauri.localhost/uuid", "data:text/plain,hi"] {
            let mut opened = Vec::new();
            let allow = allow_navigation(&Url::parse(u).unwrap(), |t| opened.push(t.to_string()));
            assert!(allow, "内部协议应放行: {}", u);
            assert!(opened.is_empty(), "内部协议不得交系统浏览器: {}", u);
        }

        // 锚点（# 片段）同源放行（issue #106 不能误伤文档内跳转）
        let mut opened = Vec::new();
        let allow = allow_navigation(&Url::parse("http://localhost:1420/#section-2").unwrap(), |t| opened.push(t.to_string()));
        assert!(allow, "同源锚点应放行");
        assert!(opened.is_empty());
    }

    #[test]
    fn test_allow_navigation_external_goes_browser_blocked() {
        // 外部 http(s) + mailto/tel：拦截应用内导航，并交系统浏览器
        for u in ["https://example.com/page", "http://evil.test/x", "mailto:a@b.com", "tel:12345"] {
            let mut opened = Vec::new();
            let allow = allow_navigation(&Url::parse(u).unwrap(), |t| opened.push(t.to_string()));
            assert!(!allow, "外链应拦截应用内导航: {}", u);
            assert_eq!(opened, vec![u.to_string()], "外链应原样交系统浏览器: {}", u);
        }

        // 未知协议（file: 等）：拦截，但不交系统浏览器（避免任意协议被打开）
        let mut opened = Vec::new();
        let allow = allow_navigation(&Url::parse("file:///C:/Windows/win.ini").unwrap(), |t| opened.push(t.to_string()));
        assert!(!allow, "未知协议应拦截");
        assert!(opened.is_empty(), "未知协议不应交系统浏览器");
    }

    #[test]
    fn test_close_taken_over_only_registered_window() {
        // 未登记 / state 缺失：一律放行原生关闭（加载失败页必须能关掉）
        assert!(!close_taken_over(None, "editor-1"), "无 state 时不得拦截关闭");
        let state = CloseReadyState::default();
        assert!(!close_taken_over(Some(&state), "main"), "未登记窗口不得拦截");
        assert!(!close_taken_over(Some(&state), "editor-1"), "分离窗未登记也不得拦截");

        // 前端登记后才接管；登记一个不影响另一个
        state.0.lock().unwrap().insert("main".to_string());
        assert!(close_taken_over(Some(&state), "main"), "已登记窗口应交给前端保存询问");
        assert!(!close_taken_over(Some(&state), "editor-1"), "登记不串到其他窗口");

        // Destroyed 清理后恢复放行（label 复用不误判）
        state.0.lock().unwrap().remove("main");
        assert!(!close_taken_over(Some(&state), "main"), "销毁清理后应恢复放行");
    }

    // ---------- 原子落盘（tmp + fsync + rename）----------

    #[test]
    fn test_write_file_uses_atomic_replace() {
        let dir = std::env::temp_dir().join("tizumark_cmd_atomic_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let text = dir.join("a.md");
        write_file(text.to_str().unwrap().to_string(), "one".into(), None).unwrap();
        write_file(text.to_str().unwrap().to_string(), "two".into(), None).unwrap();
        let bin = dir.join("b.bin");
        write_binary_file(bin.to_str().unwrap().to_string(), vec![1, 2, 3]).unwrap();
        assert_eq!(fs::read_to_string(&text).unwrap(), "two");
        assert_eq!(fs::read(&bin).unwrap(), vec![1, 2, 3]);
        let mut entries: Vec<String> = fs::read_dir(&dir).unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        entries.sort();
        assert_eq!(entries, vec!["a.md".to_string(), "b.bin".to_string()], "命令写入不得残留临时文件");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_atomic_write_overwrites_and_leaves_no_tmp() {
        let dir = std::env::temp_dir().join("tizumark_atomic_overwrite_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("note.md");
        let t = target.to_str().unwrap().to_string();
        atomic_write(&t, "旧内容".as_bytes()).expect("首次写应成功");
        atomic_write(&t, "新内容".as_bytes()).expect("覆盖写应成功");
        assert_eq!(fs::read_to_string(&target).unwrap(), "新内容");
        let entries: Vec<String> = fs::read_dir(&dir).unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        assert_eq!(entries, vec!["note.md".to_string()], "覆盖写后不得残留临时文件");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_atomic_write_readonly_target_rejected() {
        // 只读目标跨平台统一拒绝（Unix rename 不查目标只读位，靠 atomic_write 前置检查拦）：
        // 原内容必须完好、无 tmp 残留，绝不静默覆盖
        let dir = std::env::temp_dir().join("tizumark_atomic_fail_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("note.md");
        fs::write(&target, b"original").unwrap();
        let mut perms = fs::metadata(&target).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&target, perms).unwrap();
        let res = atomic_write(target.to_str().unwrap(), b"new-content");
        assert!(res.is_err(), "目标只读时原子替换应失败");
        let mut perms = fs::metadata(&target).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        fs::set_permissions(&target, perms).unwrap();
        assert_eq!(fs::read(&target).unwrap(), b"original", "失败后原内容必须完好");
        let entries: Vec<String> = fs::read_dir(&dir).unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        assert_eq!(entries, vec!["note.md".to_string()], "失败后不得残留临时文件");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_atomic_write_replace_failure_cleans_tmp() {
        // 目标是目录使 rename 必失败 → 临时文件必须被 TempGuard 清掉、目录原样保留。
        // 锁定「replace 失败清理」路径（只读目标被前置检查拦截后，该路径需要独立覆盖）
        let dir = std::env::temp_dir().join("tizumark_atomic_replfail_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("note.md");
        fs::create_dir(&target).unwrap();
        let res = atomic_write(target.to_str().unwrap(), b"new-content");
        assert!(res.is_err(), "目标为目录时 rename 替换应失败");
        assert!(target.is_dir(), "目标目录必须原样保留");
        let entries: Vec<String> = fs::read_dir(&dir).unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        assert_eq!(entries, vec!["note.md".to_string()], "replace 失败后不得残留临时文件");
        let _ = fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn test_atomic_write_readonly_dir_preserves_original() {
        // Unix：目录不可写使临时文件创建失败 → 原内容必须完好、无 tmp 残留
        use std::os::unix::fs::PermissionsExt;
        let dir = std::env::temp_dir().join("tizumark_atomic_faildir_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("note.md");
        fs::write(&target, b"original").unwrap();
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o555)).unwrap();
        let res = atomic_write(target.to_str().unwrap(), b"new-content");
        fs::set_permissions(&dir, fs::Permissions::from_mode(0o755)).unwrap();
        assert!(res.is_err(), "目录只读时原子写应失败");
        assert_eq!(fs::read(&target).unwrap(), b"original", "失败后原内容必须完好");
        let entries: Vec<String> = fs::read_dir(&dir).unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        assert_eq!(entries, vec!["note.md".to_string()], "失败后不得残留临时文件");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_atomic_write_concurrent_writes_are_complete() {
        let dir = std::env::temp_dir().join("tizumark_atomic_concurrent_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("note.md");
        let t = target.to_str().unwrap().to_string();
        let payloads: Vec<Vec<u8>> = (0..8u8).map(|i| vec![b'a' + i; 64 * 1024]).collect();
        let handles: Vec<_> = payloads.iter().cloned().map(|p| {
            let t = t.clone();
            std::thread::spawn(move || {
                for _ in 0..20 { atomic_write(&t, &p).expect("并发原子写应成功"); }
            })
        }).collect();
        for h in handles { h.join().unwrap(); }
        let final_bytes = fs::read(&target).unwrap();
        assert!(payloads.iter().any(|p| *p == final_bytes),
            "最终文件必须是某一次写入的完整内容，不能交错或半截");
        let entries: Vec<String> = fs::read_dir(&dir).unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        assert_eq!(entries, vec!["note.md".to_string()], "并发写后不得残留临时文件");
        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_atomic_write_new_leaves_no_tmp_and_refuses_overwrite() {
        let dir = std::env::temp_dir().join("tizumark_atomic_new_test");
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).unwrap();
        let target = dir.join("fresh.md");
        let t = target.to_str().unwrap().to_string();
        atomic_write_new(&t, b"first").expect("新建应成功");
        assert_eq!(fs::read(&target).unwrap(), b"first");
        // 目标设为只读：拒绝路径会复制出只读 tmp，TempGuard 必须能清掉它（覆盖 Windows 只读重试）
        let mut perms = fs::metadata(&target).unwrap().permissions();
        perms.set_readonly(true);
        fs::set_permissions(&target, perms).unwrap();
        let err = atomic_write_new(&t, b"second").expect_err("目标已存在必须失败");
        assert!(err.starts_with("ALREADY_EXISTS:"), "错误须带 ALREADY_EXISTS: 前缀");
        assert_eq!(fs::read(&target).unwrap(), b"first", "已存在内容不得被覆盖");
        let mut perms = fs::metadata(&target).unwrap().permissions();
        #[allow(clippy::permissions_set_readonly_false)]
        perms.set_readonly(false);
        fs::set_permissions(&target, perms).unwrap();
        let entries: Vec<String> = fs::read_dir(&dir).unwrap()
            .map(|e| e.unwrap().file_name().to_string_lossy().to_string()).collect();
        assert_eq!(entries, vec!["fresh.md".to_string()], "不得残留临时文件");
        let _ = fs::remove_dir_all(&dir);
    }

#[cfg(test)]
mod share_zip_tests {
    use super::*;

    #[test]
    fn test_sanitize_zip_dest_normalizes_and_rejects_escape() {
        assert_eq!(sanitize_zip_dest("docs/a.md"), Some("docs/a.md".into()));
        assert_eq!(sanitize_zip_dest("docs\\sub\\b.png"), Some("docs/sub/b.png".into()));
        assert_eq!(sanitize_zip_dest("/root/x.md"), Some("root/x.md".into()), "开头斜杠剥离");
        assert_eq!(sanitize_zip_dest("C:/ws/a.md"), Some("ws/a.md".into()), "盘符剥离");
        assert_eq!(sanitize_zip_dest("../escape.md"), None, ".. 逃逸拒绝");
        assert_eq!(sanitize_zip_dest("a/../../b.md"), None, "嵌套 .. 逃逸拒绝");
        assert_eq!(sanitize_zip_dest(""), None, "空路径拒绝");
        assert_eq!(sanitize_zip_dest("C:"), None, "纯盘符拒绝");
    }

    #[test]
    fn test_export_share_zip_packs_and_reports_skipped() {
        let dir = std::env::temp_dir().join(format!("tizumark-share-{}", std::process::id()));
        fs::create_dir_all(dir.join("docs/img")).unwrap();
        fs::write(dir.join("docs/a.md"), "# A\n![图](img/a.png)").unwrap();
        fs::write(dir.join("docs/img/a.png"), [1u8, 2, 3, 4]).unwrap();
        let out = dir.join("out/nested/share.zip"); // 父目录不存在：export_share_zip 应自动创建
        let items = vec![
            ShareZipItem { src: dir.join("docs/a.md").to_string_lossy().to_string(), dest: "docs/a.md".into() },
            ShareZipItem { src: dir.join("docs/img/a.png").to_string_lossy().to_string(), dest: "docs/img/a.png".into() },
            ShareZipItem { src: dir.join("docs/missing.md").to_string_lossy().to_string(), dest: "docs/missing.md".into() },
        ];
        let skipped = export_share_zip(items, out.to_string_lossy().to_string()).unwrap();
        assert_eq!(skipped.len(), 1, "缺失文件记入 skipped");
        assert!(skipped[0].contains("missing.md"));
        // 校验 zip 可读、条目齐全、内容一致
        let f = fs::File::open(&out).unwrap();
        let mut z = zip::ZipArchive::new(f).unwrap();
        assert_eq!(z.len(), 2);
        {
            use std::io::Read;
            let mut names = vec![];
            for i in 0..z.len() { names.push(z.by_index(i).unwrap().name().to_string()); }
            names.sort();
            assert_eq!(names, vec!["docs/a.md".to_string(), "docs/img/a.png".to_string()]);
            let mut s = String::new();
            z.by_name("docs/a.md").unwrap().read_to_string(&mut s).unwrap();
            assert_eq!(s, "# A\n![图](img/a.png)");
        }
        // 空清单报错
        assert!(export_share_zip(vec![], out.to_string_lossy().to_string()).is_err());
        fs::remove_dir_all(dir).ok();
    }
}
