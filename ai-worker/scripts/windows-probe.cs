// 仅检查当前登录用户的活动连接。无 URL、无凭据、不发请求也不输出系统设置。
using System;
using System.Runtime.InteropServices;
internal static class DirectConnection {
    [StructLayout(LayoutKind.Sequential)]
    struct ProxyConfig {
        public int autoDetect;
        public IntPtr autoConfigUrl, proxy, bypass;
    }
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("winhttp.dll")]
    static extern bool WinHttpGetIEProxyConfigForCurrentUser(out ProxyConfig settings);
    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("kernel32.dll")]
    static extern IntPtr GlobalFree(IntPtr ptr);
    static int Main() {
        ProxyConfig settings;
        if (!WinHttpGetIEProxyConfigForCurrentUser(out settings)) return 2;
        try {
            if (settings.autoDetect != 0 || settings.autoConfigUrl != IntPtr.Zero || settings.proxy != IntPtr.Zero) return 1;
            Console.WriteLine("DIRECT");
            return 0;
        } finally {
            if (settings.autoConfigUrl != IntPtr.Zero) GlobalFree(settings.autoConfigUrl);
            if (settings.proxy != IntPtr.Zero) GlobalFree(settings.proxy);
            if (settings.bypass != IntPtr.Zero) GlobalFree(settings.bypass);
        }
    }
}
