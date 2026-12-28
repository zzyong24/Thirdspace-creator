// 只加入一次性的隔离客户端。应用内测试只能报告、切换指定尺寸、读取脱敏计数和退出。
use serde_json::{json, Value};
use std::io::Write;
use std::path::PathBuf;
use std::sync::OnceLock;
use tauri::Manager;

static PORT: OnceLock<u16> = OnceLock::new();
static OUT: OnceLock<PathBuf> = OnceLock::new();

pub fn set_port(port: u16) {
    PORT.set(port).unwrap();
}

pub fn check_directory() {
    let dir = PathBuf::from(std::env::var_os("T1530_OUT").expect("仅限验收目录"));
    assert!(dir.is_absolute() && dir.is_dir());
    assert_eq!(std::fs::read_to_string(dir.join("owner")).unwrap().trim(), "creatoros-1530-4ffe1971");
    assert!(env!("CREATOROS_BUILTIN_APP_IDENTIFIER").starts_with("dev.creatoros.t1530.q"));
    assert_eq!(env!("CREATOROS_BUILTIN_KEYCHAIN_SERVICE"),env!("CREATOROS_BUILTIN_APP_IDENTIFIER"));
    OUT.set(dir).unwrap();
}

fn load(name:&str) -> Result<Value,String> {
    let file = OUT.get().unwrap().join(name);
    let bytes = std::fs::read(file).map_err(|_|format!("无法读取 {name}"))?;
    serde_json::from_slice(&bytes).map_err(|_|format!("无效 {name}"))
}

fn record(phase:u8, kind:&str, data:Value) -> Result<(),String> {
    let row=json!({"phase":phase,"kind":kind,"data":data,"pid":std::process::id(),
        "at":std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).unwrap().as_millis()});
    let mut out=std::fs::OpenOptions::new().create(true).append(true)
        .open(OUT.get().unwrap().join("native.jsonl")).map_err(|_|"无法打开报告")?;
    writeln!(out, "{row}").map_err(|_|"无法写入报告".into())
}

#[tauri::command]
pub async fn native_trial(window:tauri::WebviewWindow, op:String, data:Value) -> Result<Value,String> {
    let url=window.url().map_err(|_|"无窗口地址")?;
    if window.label()!="main" || url.scheme()!="http" || url.host_str()!=Some("127.0.0.1")
        || url.port().is_none() || url.port()!=PORT.get().copied() || data.to_string().len()>32000 {
        return Err("仅接受本次原生主窗口的自测".into());
    }
    let phase=std::env::var("T1530_PHASE").ok().and_then(|s|s.parse::<u8>().ok()).ok_or("无轮次")?;
    let dir=OUT.get().unwrap();
    let geometry=|| -> Result<Value,String> {
        let real=window.inner_size().map_err(|_|"读取原生尺寸失败")?;
        let dpr=window.scale_factor().map_err(|_|"读取系统缩放失败")?;
        Ok(json!({"width":real.width,"height":real.height,"scale":dpr,
            "visible":window.is_visible().unwrap_or(false),"focused":window.is_focused().unwrap_or(false)}))
    };
    match op.as_str() {
        "open" => {
            let data_dir=window.app_handle().path().app_data_dir().map_err(|_|"无数据路径")?;
            let app_id=env!("CREATOROS_BUILTIN_APP_IDENTIFIER");
            let config=load("trial.json")?;
            if data_dir.file_name().and_then(|s|s.to_str())!=Some(app_id) { return Err("数据目录不符".into()); }
            let engine=tauri::webview_version().map_err(|_|"无原生 WebView 版本")?;
            let event=json!({"os":std::env::consts::OS,"arch":std::env::consts::ARCH,
                "version":env!("CARGO_PKG_VERSION"),"id":app_id,"debug":cfg!(debug_assertions),
                "webview":engine,"port":url.port(),"window":geometry()?,"isolated":true,"page":url.path()});
            record(phase,"window",event)?;
            std::fs::write(dir.join("data-dir"),data_dir.to_string_lossy().as_bytes()).map_err(|_|"路径写入失败")?;
            Ok(json!({"state":load("state.json")?,"phase":phase,"port":config["port"],"debug":cfg!(debug_assertions)}))
        }
        "save" => {
            std::fs::write(dir.join("state.json"),data.to_string()).map_err(|_|"写入自测进度失败")?;
            Ok(json!(true))
        }
        "probe" => load("probe.json"),
        "geometry" => geometry(),
        "size" => {
            let w=data["w"].as_u64().unwrap_or(0);
            let h=data["h"].as_u64().unwrap_or(0);
            if !matches!((w,h),(760,480)|(1280,800)|(1920,1080)|(3440,900)|(3440,1440)) {return Err("尺寸不在自测范围".into());}
            let inset=data["inset"].as_u64().unwrap_or(0);
            if inset>64 {return Err("标题栏高度不符".into());}
            window.set_size(tauri::LogicalSize::new(w as f64,(h+inset) as f64)).map_err(|_|"调窗失败")?;
            geometry()
        }
        "report" => {
            let kind=data["kind"].as_str().ok_or("缺少报告类型")?;
            if !kind.chars().all(|c| c.is_ascii_lowercase() || c=='-') {return Err("报告类型不符".into())}
            record(phase,kind,data["data"].clone())?;
            if kind=="journey-stage" && data["data"]["stage"]=="resume" && phase==2 {
                std::fs::write(dir.join("resume"),b"1").map_err(|_|"无法记录继续节点")?;
            }
            Ok(json!(true))
        }
        "stop" => {
            record(phase,"exit",data)?;
            let app=window.app_handle().clone();
            std::thread::spawn(move||{std::thread::sleep(std::time::Duration::from_millis(280));app.exit(0);});
            Ok(json!(true))
        }
        _=>Err("未知自测操作".into()),
    }
}
