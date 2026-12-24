using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Drawing;
using System.Drawing.Drawing2D;
using System.IO;
using System.Media;
using System.Net;
using System.Net.Sockets;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using System.Windows.Forms;
using Microsoft.Win32;

namespace SpotifyQuickAdd
{
    internal static class Program
    {
        [STAThread]
        private static void Main(string[] args)
        {
            bool createdNew;
            using (new Mutex(true, "SpotifyQuickAddTray_SingleInstance_v1", out createdNew))
            {
                if (!createdNew)
                {
                    // Уже запущен
                    return;
                }

                RaisePrioritySafe();
                SetProcessDPIAwareSafe();
                EnableModernTlsSafe();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new TrayAppContext(args));
            }
        }

        // Планировщик Windows запускает задачи с приоритетом ниже обычного: рядом с игрой на полном
        // процессоре хоткей и HUD ждали бы своей очереди. Его же наследуют программы, которые запускает агент.
        private static void RaisePrioritySafe()
        {
            try
            {
                using (Process me = Process.GetCurrentProcess())
                {
                    if (me.PriorityClass == ProcessPriorityClass.BelowNormal || me.PriorityClass == ProcessPriorityClass.Idle)
                        me.PriorityClass = ProcessPriorityClass.Normal;
                }
                Thread.CurrentThread.Priority = ThreadPriority.Normal;
            }
            catch { }
        }

        [DllImport("user32.dll")]
        private static extern bool SetProcessDPIAware();

        private static void SetProcessDPIAwareSafe()
        {
            try { SetProcessDPIAware(); } catch { }
        }

        private static void EnableModernTlsSafe()
        {
            try
            {
                // .NET 4.0 по умолчанию использует TLS 1.0, а CDN Spotify (i.scdn.co) требует TLS 1.2+
                ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072 | (SecurityProtocolType)12288;
                ServicePointManager.DefaultConnectionLimit = 12;
                ServicePointManager.Expect100Continue = false;
            }
            catch
            {
                try { ServicePointManager.SecurityProtocol = (SecurityProtocolType)3072; } catch { }
            }
        }
    }

    // Одна глобальная горячая клавиша: id, ключ в config.ini, название и команда для Spotify
    internal sealed class HotkeySlot
    {
        public readonly int Id;
        public readonly string Prefix;   // <Prefix>Modifiers / <Prefix>VirtualKey в config.ini
        public readonly string Title;
        public readonly string MenuIcon;
        public readonly string Action;
        public uint Modifiers;
        public uint VirtualKey;
        public bool Registered;

        public HotkeySlot(int id, string prefix, string title, string menuIcon, string action, uint modifiers, uint virtualKey)
        {
            Id = id;
            Prefix = prefix;
            Title = title;
            MenuIcon = menuIcon;
            Action = action;
            Modifiers = modifiers;
            VirtualKey = virtualKey;
        }
    }

    internal sealed class AppConfig
    {
        public readonly List<HotkeySlot> Hotkeys = new List<HotkeySlot>();

        public bool SoundEnabled = true;
        public bool OverlayEnabled = true;                  // HUD при действиях хоткеями
        public bool AutoHudEnabled = true;                  // HUD «Сейчас играет» при каждой смене трека
        public bool AutoHudSkipWhenSpotifyFocused = true;   // не показывать, когда Spotify и так перед глазами
        public string HudCorner = "top-right";              // top-right | bottom-right | top-left | bottom-left
        public int Port = 29741;
        public bool UpdateCheckEnabled = true;              // раз в день смотреть новый релиз на GitHub
        public string LastRunVersion = "";                  // чтобы после обновления сказать «обновлено до …»

        private readonly string _path;

        public AppConfig(string path)
        {
            _path = path;
            uint ctrlAlt = NativeMethods.MOD_CONTROL | NativeMethods.MOD_ALT;
            Hotkeys.Add(new HotkeySlot(HotkeyWindow.ID_QUICK_ADD, "", "Добавить трек", "⚡", "quick_add", 0, (uint)Keys.F7));
            Hotkeys.Add(new HotkeySlot(HotkeyWindow.ID_NEXT_TRACK, "Next", "Следующий трек", "⏭", "next_track", ctrlAlt, (uint)Keys.Right));
            Hotkeys.Add(new HotkeySlot(HotkeyWindow.ID_PREV_TRACK, "Prev", "Предыдущий трек", "⏮", "prev_track", ctrlAlt, (uint)Keys.Left));
            Hotkeys.Add(new HotkeySlot(HotkeyWindow.ID_PLAY_PAUSE, "PlayPause", "Пауза / Плей", "⏯", "toggle_play", ctrlAlt, (uint)Keys.Down));
            Hotkeys.Add(new HotkeySlot(HotkeyWindow.ID_LIKE, "Like", "Больше такого", "♥", "wave_like", ctrlAlt, (uint)Keys.Oemplus));
            Hotkeys.Add(new HotkeySlot(HotkeyWindow.ID_DISLIKE, "Dislike", "Не то", "✕", "wave_dislike", ctrlAlt, (uint)Keys.OemMinus));
            Hotkeys.Add(new HotkeySlot(HotkeyWindow.ID_VOLUME_UP, "VolumeUp", "Громче", "🔊", "volume_up", ctrlAlt, (uint)Keys.PageUp));
            Hotkeys.Add(new HotkeySlot(HotkeyWindow.ID_VOLUME_DOWN, "VolumeDown", "Тише", "🔉", "volume_down", ctrlAlt, (uint)Keys.PageDown));
            Hotkeys.Add(new HotkeySlot(HotkeyWindow.ID_MUTE, "Mute", "Без звука", "🔇", "toggle_mute", ctrlAlt, (uint)Keys.End));
            Load();
        }

        public HotkeySlot Slot(int id)
        {
            foreach (HotkeySlot s in Hotkeys)
            {
                if (s.Id == id) return s;
            }
            return null;
        }

        public void Load()
        {
            if (!File.Exists(_path))
            {
                Save();
                return;
            }

            try
            {
                foreach (string rawLine in File.ReadAllLines(_path, Encoding.UTF8))
                {
                    string line = rawLine.Trim();
                    if (line.Length == 0 || line.StartsWith("#") || line.StartsWith(";"))
                        continue;
                    int eq = line.IndexOf('=');
                    if (eq <= 0) continue;
                    string key = line.Substring(0, eq).Trim();
                    string val = line.Substring(eq + 1).Trim();

                    uint uVal;
                    bool bVal;
                    int iVal;
                    bool handled = false;
                    foreach (HotkeySlot s in Hotkeys)
                    {
                        if (key.Equals(s.Prefix + "Modifiers", StringComparison.OrdinalIgnoreCase) && uint.TryParse(val, out uVal))
                        {
                            s.Modifiers = uVal;
                            handled = true;
                            break;
                        }
                        if (key.Equals(s.Prefix + "VirtualKey", StringComparison.OrdinalIgnoreCase) && uint.TryParse(val, out uVal))
                        {
                            s.VirtualKey = uVal;
                            handled = true;
                            break;
                        }
                    }
                    if (handled) continue;

                    if (key.Equals("SoundEnabled", StringComparison.OrdinalIgnoreCase) && bool.TryParse(val, out bVal))
                        SoundEnabled = bVal;
                    else if (key.Equals("OverlayEnabled", StringComparison.OrdinalIgnoreCase) && bool.TryParse(val, out bVal))
                        OverlayEnabled = bVal;
                    else if (key.Equals("AutoHudEnabled", StringComparison.OrdinalIgnoreCase) && bool.TryParse(val, out bVal))
                        AutoHudEnabled = bVal;
                    else if (key.Equals("AutoHudSkipWhenSpotifyFocused", StringComparison.OrdinalIgnoreCase) && bool.TryParse(val, out bVal))
                        AutoHudSkipWhenSpotifyFocused = bVal;
                    else if (key.Equals("HudCorner", StringComparison.OrdinalIgnoreCase) && IsValidCorner(val))
                        HudCorner = val;
                    else if (key.Equals("Port", StringComparison.OrdinalIgnoreCase) && int.TryParse(val, out iVal) && iVal > 1024 && iVal < 65535)
                        Port = iVal;
                    else if (key.Equals("UpdateCheckEnabled", StringComparison.OrdinalIgnoreCase) && bool.TryParse(val, out bVal))
                        UpdateCheckEnabled = bVal;
                    else if (key.Equals("LastRunVersion", StringComparison.OrdinalIgnoreCase) && UpdateChecker.ParseVersion(val) != null)
                        LastRunVersion = val;
                }
            }
            catch { }
        }

        public static bool IsValidCorner(string corner)
        {
            return corner == "top-right" || corner == "bottom-right" || corner == "top-left" || corner == "bottom-left";
        }

        public void Save()
        {
            try
            {
                var sb = new StringBuilder();
                sb.AppendLine("# Конфигурация Spotify Quick Add Tray Helper");
                foreach (HotkeySlot s in Hotkeys)
                {
                    sb.AppendLine(s.Prefix + "Modifiers=" + s.Modifiers);
                    sb.AppendLine(s.Prefix + "VirtualKey=" + s.VirtualKey);
                }
                sb.AppendLine("SoundEnabled=" + (SoundEnabled ? "true" : "false"));
                sb.AppendLine("OverlayEnabled=" + (OverlayEnabled ? "true" : "false"));
                sb.AppendLine("AutoHudEnabled=" + (AutoHudEnabled ? "true" : "false"));
                sb.AppendLine("AutoHudSkipWhenSpotifyFocused=" + (AutoHudSkipWhenSpotifyFocused ? "true" : "false"));
                sb.AppendLine("HudCorner=" + HudCorner);
                sb.AppendLine("Port=" + Port);
                sb.AppendLine("UpdateCheckEnabled=" + (UpdateCheckEnabled ? "true" : "false"));
                if (!string.IsNullOrEmpty(LastRunVersion)) sb.AppendLine("LastRunVersion=" + LastRunVersion);
                File.WriteAllText(_path, sb.ToString(), Encoding.UTF8);
            }
            catch { }
        }

        public string FormatHotkey()
        {
            HotkeySlot add = Slot(HotkeyWindow.ID_QUICK_ADD);
            return FormatCombo(add.Modifiers, add.VirtualKey);
        }

        public static string FormatCombo(uint mods, uint vk)
        {
            var parts = new List<string>();
            if ((mods & NativeMethods.MOD_CONTROL) != 0) parts.Add("Ctrl");
            if ((mods & NativeMethods.MOD_ALT) != 0) parts.Add("Alt");
            if ((mods & NativeMethods.MOD_SHIFT) != 0) parts.Add("Shift");
            if ((mods & NativeMethods.MOD_WIN) != 0) parts.Add("Win");

            Keys k = (Keys)vk;
            parts.Add(KeyToFriendlyName(k));
            return string.Join(" + ", parts.ToArray());
        }

        public static string KeyToFriendlyName(Keys k)
        {
            if (k >= Keys.D0 && k <= Keys.D9)
                return ((int)(k - Keys.D0)).ToString();
            if (k >= Keys.NumPad0 && k <= Keys.NumPad9)
                return "Num " + ((int)(k - Keys.NumPad0));
            switch (k)
            {
                case Keys.Add: return "Num +";
                case Keys.Subtract: return "Num -";
                case Keys.Multiply: return "Num *";
                case Keys.Divide: return "Num /";
                case Keys.Oemplus: return "=";
                case Keys.OemMinus: return "-";
                case Keys.Oemtilde: return "~";
                case Keys.OemOpenBrackets: return "[";
                case Keys.OemCloseBrackets: return "]";
                case Keys.OemSemicolon: return ";";
                case Keys.OemQuotes: return "'";
                case Keys.Oemcomma: return ",";
                case Keys.OemPeriod: return ".";
                case Keys.OemQuestion: return "/";
                case Keys.Prior: return "Page Up";
                case Keys.Next: return "Page Down";
                case Keys.Left: return "←";
                case Keys.Right: return "→";
                case Keys.Up: return "↑";
                case Keys.Down: return "↓";
                case Keys.OemPipe: return "\\";
                default: return k.ToString();
            }
        }
    }

    internal static class NativeMethods
    {
        public const uint HANDLE_FLAG_INHERIT = 1;

        [DllImport("kernel32.dll", SetLastError = true)]
        public static extern bool SetHandleInformation(IntPtr hObject, uint dwMask, uint dwFlags);

        public const int WM_HOTKEY = 0x0312;

        public const uint MOD_ALT = 0x0001;
        public const uint MOD_CONTROL = 0x0002;
        public const uint MOD_SHIFT = 0x0004;
        public const uint MOD_WIN = 0x0008;
        public const uint MOD_NOREPEAT = 0x4000;

        public const int WS_EX_TOPMOST = 0x00000008;
        public const int WS_EX_TRANSPARENT = 0x00000020;
        public const int WS_EX_TOOLWINDOW = 0x00000080;
        public const int WS_EX_NOACTIVATE = 0x08000000;

        public static readonly IntPtr HWND_TOPMOST = new IntPtr(-1);
        public const uint SWP_NOACTIVATE = 0x0010;
        public const uint SWP_SHOWWINDOW = 0x0040;

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool RegisterHotKey(IntPtr hWnd, int id, uint fsModifiers, uint vk);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool UnregisterHotKey(IntPtr hWnd, int id);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool SetWindowPos(IntPtr hWnd, IntPtr hWndInsertAfter, int X, int Y, int cx, int cy, uint uFlags);

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool DestroyIcon(IntPtr hIcon);

        // Слоистое окно HUD (per-pixel alpha)
        public const int WS_EX_LAYERED = 0x00080000;
        public const int ULW_ALPHA = 0x00000002;
        public const byte AC_SRC_OVER = 0x00;
        public const byte AC_SRC_ALPHA = 0x01;

        [StructLayout(LayoutKind.Sequential)]
        public struct POINT
        {
            public int X;
            public int Y;
            public POINT(int x, int y) { X = x; Y = y; }
        }

        [StructLayout(LayoutKind.Sequential)]
        public struct SIZE
        {
            public int cx;
            public int cy;
            public SIZE(int w, int h) { cx = w; cy = h; }
        }

        [StructLayout(LayoutKind.Sequential, Pack = 1)]
        public struct BLENDFUNCTION
        {
            public byte BlendOp;
            public byte BlendFlags;
            public byte SourceConstantAlpha;
            public byte AlphaFormat;
        }

        [DllImport("user32.dll", SetLastError = true)]
        public static extern bool UpdateLayeredWindow(IntPtr hwnd, IntPtr hdcDst, ref POINT pptDst, ref SIZE psize, IntPtr hdcSrc, ref POINT pptSrc, int crKey, ref BLENDFUNCTION pblend, int dwFlags);

        [DllImport("user32.dll")]
        public static extern IntPtr GetDC(IntPtr hWnd);

        [DllImport("user32.dll")]
        public static extern int ReleaseDC(IntPtr hWnd, IntPtr hDC);

        [DllImport("gdi32.dll")]
        public static extern IntPtr CreateCompatibleDC(IntPtr hDC);

        [DllImport("gdi32.dll")]
        public static extern bool DeleteDC(IntPtr hdc);

        [DllImport("gdi32.dll")]
        public static extern IntPtr SelectObject(IntPtr hDC, IntPtr hObject);

        [DllImport("gdi32.dll")]
        public static extern bool DeleteObject(IntPtr hObject);

        // Кто сейчас на переднем плане (чтобы не показывать авто-HUD поверх самого Spotify)
        [DllImport("user32.dll")]
        public static extern IntPtr GetForegroundWindow();

        [DllImport("user32.dll")]
        public static extern uint GetWindowThreadProcessId(IntPtr hWnd, out uint processId);
    }

    internal sealed class HotkeyWindow : NativeWindow, IDisposable
    {
        public const int ID_QUICK_ADD = 9001;
        public const int ID_NEXT_TRACK = 9002;
        public const int ID_PREV_TRACK = 9003;
        public const int ID_PLAY_PAUSE = 9004;
        public const int ID_LIKE = 9005;
        public const int ID_DISLIKE = 9006;
        public const int ID_VOLUME_UP = 9007;
        public const int ID_VOLUME_DOWN = 9008;
        public const int ID_MUTE = 9009;

        public event Action<int> HotkeyPressed;
        private readonly HashSet<int> _registeredIds = new HashSet<int>();

        public HotkeyWindow()
        {
            CreateHandle(new CreateParams());
        }

        public bool Register(int id, uint modifiers, uint vk)
        {
            Unregister(id);
            bool ok = NativeMethods.RegisterHotKey(
                Handle,
                id,
                modifiers | NativeMethods.MOD_NOREPEAT,
                vk
            );
            if (ok) _registeredIds.Add(id);
            return ok;
        }

        public void Unregister(int id)
        {
            if (_registeredIds.Contains(id))
            {
                NativeMethods.UnregisterHotKey(Handle, id);
                _registeredIds.Remove(id);
            }
        }

        public void UnregisterAll()
        {
            foreach (int id in new List<int>(_registeredIds))
            {
                NativeMethods.UnregisterHotKey(Handle, id);
            }
            _registeredIds.Clear();
        }

        protected override void WndProc(ref Message m)
        {
            if (m.Msg == NativeMethods.WM_HOTKEY)
            {
                int id = m.WParam.ToInt32();
                if (_registeredIds.Contains(id))
                {
                    var handler = HotkeyPressed;
                    if (handler != null) handler(id);
                    return;
                }
            }
            base.WndProc(ref m);
        }

        public void Dispose()
        {
            UnregisterAll();
            DestroyHandle();
        }
    }

    // Синтез мягких звуковых сигналов в памяти (без внешних .wav файлов и без резкого системного бипа)
    internal static class ChimePlayer
    {
        private static readonly byte[] AddedWav = BuildTwoToneWav(587.33, 880.0, 0.075, 0.11, 0.18);
        private static readonly byte[] DuplicateWav = BuildTwoToneWav(523.25, 523.25, 0.055, 0.075, 0.13);
        private static readonly byte[] ErrorWav = BuildTwoToneWav(415.30, 311.13, 0.08, 0.12, 0.16);

        public static void PlayAdded() { PlayBytes(AddedWav); }
        public static void PlayDuplicate() { PlayBytes(DuplicateWav); }
        public static void PlayError() { PlayBytes(ErrorWav); }

        private static void PlayBytes(byte[] wavBytes)
        {
            ThreadPool.QueueUserWorkItem(_ =>
            {
                try
                {
                    using (var ms = new MemoryStream(wavBytes, false))
                    using (var sp = new SoundPlayer(ms))
                    {
                        sp.PlaySync();
                    }
                }
                catch { }
            });
        }

        private static byte[] BuildTwoToneWav(double freq1, double freq2, double dur1Sec, double dur2Sec, double volume)
        {
            const int sampleRate = 44100;
            const double gapSec = 0.02;
            int n1 = (int)(sampleRate * dur1Sec);
            int nGap = (int)(sampleRate * gapSec);
            int n2 = (int)(sampleRate * dur2Sec);
            int totalSamples = n1 + nGap + n2;

            using (var ms = new MemoryStream())
            using (var bw = new BinaryWriter(ms))
            {
                int dataSize = totalSamples * 2;
                bw.Write(Encoding.ASCII.GetBytes("RIFF"));
                bw.Write(36 + dataSize);
                bw.Write(Encoding.ASCII.GetBytes("WAVE"));
                bw.Write(Encoding.ASCII.GetBytes("fmt "));
                bw.Write(16);
                bw.Write((short)1); // PCM
                bw.Write((short)1); // Mono
                bw.Write(sampleRate);
                bw.Write(sampleRate * 2);
                bw.Write((short)2);
                bw.Write((short)16);
                bw.Write(Encoding.ASCII.GetBytes("data"));
                bw.Write(dataSize);

                WriteNote(bw, freq1, n1, sampleRate, volume);
                for (int i = 0; i < nGap; i++) bw.Write((short)0);
                WriteNote(bw, freq2, n2, sampleRate, volume);

                bw.Flush();
                return ms.ToArray();
            }
        }

        private static void WriteNote(BinaryWriter bw, double freq, int samples, int sampleRate, double volume)
        {
            int attackSamples = Math.Max(1, (int)(sampleRate * 0.008));
            for (int i = 0; i < samples; i++)
            {
                double t = (double)i / sampleRate;
                double attack = i < attackSamples ? (double)i / attackSamples : 1.0;
                double decay = Math.Exp(-3.5 * i / samples);
                double wave = Math.Sin(2.0 * Math.PI * freq * t) + 0.25 * Math.Sin(4.0 * Math.PI * freq * t);
                double sample = wave * 0.8 * volume * attack * decay;
                if (sample > 1.0) sample = 1.0;
                if (sample < -1.0) sample = -1.0;
                bw.Write((short)(sample * 32760));
            }
        }
    }

    // Кэш обложек треков (асинхронная подгрузка только с официального CDN Spotify)
    // ------------------------------------------------------------------
    // Обновления SpotiFeatures из GitHub Releases.
    // Проверка: GET api.github.com/repos/<Repo>/releases/latest (без токена, без личных данных).
    // Ставим только архив SpotiFeatures-vX.Y.Z.zip этого репозитория, скачанный по HTTPS,
    // и только если его SHA-256 совпал с digest, который GitHub публикует для файла релиза.
    // Установка — install.ps1 -Silent из распакованного архива; ставится только по клику пользователя.
    // ------------------------------------------------------------------
    internal sealed class ReleaseInfo
    {
        public string Version = "";
        public string Tag = "";
        public string AssetName = "";
        public string AssetUrl = "";
        public string Sha256 = "";   // 64 hex, нижний регистр
        public long Size;
        public string PageUrl = "";
    }

    internal static class UpdateChecker
    {
        public const string Repo = "nypzlst/spotifeatures";
        public const string BuiltVersion = "1.10.1"; // tools/release.js держит равным package.json
        public const string ApiUrl = "https://api.github.com/repos/" + Repo + "/releases/latest";
        public const string DownloadPrefix = "https://github.com/" + Repo + "/releases/download/";
        public const string PagePrefix = "https://github.com/" + Repo + "/";
        private const long MaxAssetBytes = 30L * 1024 * 1024;
        private const string UserAgent = "SpotiFeatures-Tray";

        // «1.5.1» / «v1.5.1» -> [1,5,1]; null, если не X.Y.Z
        public static int[] ParseVersion(string v)
        {
            if (string.IsNullOrEmpty(v)) return null;
            v = v.Trim();
            if (v.StartsWith("v", StringComparison.OrdinalIgnoreCase)) v = v.Substring(1);
            string[] parts = v.Split('.');
            if (parts.Length != 3) return null;
            var res = new int[3];
            for (int i = 0; i < 3; i++)
            {
                int n;
                if (!int.TryParse(parts[i], System.Globalization.NumberStyles.None, System.Globalization.CultureInfo.InvariantCulture, out n)) return null;
                res[i] = n;
            }
            return res;
        }

        // >0, если a новее b. Неизвестная (null) версия считается самой старой.
        public static int CompareVersions(string a, string b)
        {
            int[] x = ParseVersion(a), y = ParseVersion(b);
            if (x == null && y == null) return 0;
            if (x == null) return -1;
            if (y == null) return 1;
            for (int i = 0; i < 3; i++)
            {
                if (x[i] != y[i]) return x[i] > y[i] ? 1 : -1;
            }
            return 0;
        }

        private static string Str(Dictionary<string, object> d, string key)
        {
            object o;
            return d != null && d.TryGetValue(key, out o) && o != null ? Convert.ToString(o, System.Globalization.CultureInfo.InvariantCulture) : "";
        }

        private static bool IsHex64(string s)
        {
            if (s == null || s.Length != 64) return false;
            foreach (char c in s)
            {
                if (!((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f'))) return false;
            }
            return true;
        }

        // Разбор ответа releases/latest. null — релиз не подходит (черновик, пре-релиз, нет архива, нет хэша, чужой URL).
        public static ReleaseInfo ParseRelease(string json)
        {
            if (string.IsNullOrEmpty(json)) return null;
            Dictionary<string, object> root;
            try { root = new JavaScriptSerializer().DeserializeObject(json) as Dictionary<string, object>; }
            catch { return null; }
            if (root == null) return null;
            if (Str(root, "draft") == "True" || Str(root, "prerelease") == "True") return null;

            string tag = Str(root, "tag_name");
            if (ParseVersion(tag) == null) return null;
            string version = tag.TrimStart('v', 'V');

            object assetsObj;
            if (!root.TryGetValue("assets", out assetsObj)) return null;
            var assets = assetsObj as object[];
            if (assets == null) return null;

            string expectedName = "SpotiFeatures-v" + version + ".zip";
            foreach (object ao in assets)
            {
                var a = ao as Dictionary<string, object>;
                if (a == null || Str(a, "name") != expectedName) continue;
                string url = Str(a, "browser_download_url");
                if (!url.StartsWith(DownloadPrefix + tag + "/", StringComparison.Ordinal)) return null;
                string digest = Str(a, "digest").ToLowerInvariant();
                if (!digest.StartsWith("sha256:")) return null;
                string sha = digest.Substring(7);
                if (!IsHex64(sha)) return null;
                long size;
                long.TryParse(Str(a, "size"), out size);
                if (size <= 0 || size > MaxAssetBytes) return null;

                var info = new ReleaseInfo();
                info.Version = version;
                info.Tag = tag;
                info.AssetName = expectedName;
                info.AssetUrl = url;
                info.Sha256 = sha;
                info.Size = size;
                string page = Str(root, "html_url");
                info.PageUrl = page.StartsWith(PagePrefix, StringComparison.Ordinal) ? page : PagePrefix + "releases";
                return info;
            }
            return null;
        }

        public static ReleaseInfo FetchLatest()
        {
            var req = (HttpWebRequest)WebRequest.Create(ApiUrl);
            req.UserAgent = UserAgent;
            req.Accept = "application/vnd.github+json";
            req.Timeout = 15000;
            req.ReadWriteTimeout = 15000;
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (var reader = new StreamReader(resp.GetResponseStream(), Encoding.UTF8))
            {
                return ParseRelease(reader.ReadToEnd());
            }
        }

        public static string Sha256Hex(string path)
        {
            using (var sha = SHA256.Create())
            using (var fs = File.OpenRead(path))
            {
                byte[] h = sha.ComputeHash(fs);
                var sb = new StringBuilder(64);
                foreach (byte b in h) sb.Append(b.ToString("x2"));
                return sb.ToString();
            }
        }

        // Скачивает архив и сверяет SHA-256. При несовпадении файл удаляется и бросается исключение.
        public static void DownloadVerified(ReleaseInfo info, string destPath)
        {
            if (!info.AssetUrl.StartsWith(DownloadPrefix, StringComparison.Ordinal))
                throw new InvalidOperationException("чужой адрес архива");
            var req = (HttpWebRequest)WebRequest.Create(info.AssetUrl);
            req.UserAgent = UserAgent;
            req.Timeout = 30000;
            req.ReadWriteTimeout = 30000;
            req.AllowAutoRedirect = true; // github.com -> release-assets.githubusercontent.com
            using (var resp = (HttpWebResponse)req.GetResponse())
            {
                if (resp.ResponseUri == null || resp.ResponseUri.Scheme != "https")
                    throw new InvalidOperationException("архив отдан не по HTTPS");
                using (Stream src = resp.GetResponseStream())
                using (var dst = File.Create(destPath))
                {
                    var buf = new byte[81920];
                    long total = 0;
                    int n;
                    while ((n = src.Read(buf, 0, buf.Length)) > 0)
                    {
                        total += n;
                        if (total > MaxAssetBytes) throw new InvalidOperationException("архив слишком большой");
                        dst.Write(buf, 0, n);
                    }
                }
            }
            string actual = Sha256Hex(destPath);
            if (actual != info.Sha256)
            {
                try { File.Delete(destPath); } catch { }
                throw new InvalidOperationException("контрольная сумма не совпала — архив повреждён или подменён");
            }
        }

        // Распаковка и тихая установка — отдельным процессом PowerShell (установщик сам перезапустит агента).
        public static Process StartInstall(string zipPath, string workDir, string log)
        {
            string script = Path.Combine(workDir, "run-update.ps1");
            string ps1 =
                "$ErrorActionPreference = 'Stop'\r\n" +
                "$zip = '" + zipPath.Replace("'", "''") + "'\r\n" +
                "$dir = '" + Path.Combine(workDir, "pkg").Replace("'", "''") + "'\r\n" +
                "$log = '" + log.Replace("'", "''") + "'\r\n" +
                "try {\r\n" +
                "    if (Test-Path $dir) { Remove-Item $dir -Recurse -Force }\r\n" +
                "    Expand-Archive -Path $zip -DestinationPath $dir -Force\r\n" +
                "    $inst = Get-ChildItem -Path $dir -Filter install.ps1 -Recurse | Select-Object -First 1\r\n" +
                "    if (-not $inst) { throw 'в архиве нет install.ps1' }\r\n" +
                "    & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $inst.FullName -Silent -LogPath $log\r\n" +
                "    exit $LASTEXITCODE\r\n" +
                "} catch {\r\n" +
                "    Add-Content -Path $log -Value ('UPDATE FAILED: ' + $_) -Encoding UTF8\r\n" +
                "    exit 1\r\n" +
                "}\r\n";
            File.WriteAllText(script, ps1, new UTF8Encoding(true));
            // UseShellExecute = true: установщик не наследует дескрипторы агента (в т.ч. сокет моста).
            // -NonInteractive: если установщик всё же спросит что-то — ошибка, а не вечное ожидание в скрытом окне.
            var psi = new ProcessStartInfo
            {
                FileName = "powershell.exe",
                Arguments = "-NoProfile -NonInteractive -ExecutionPolicy Bypass -File \"" + script + "\"",
                UseShellExecute = true,
                WindowStyle = ProcessWindowStyle.Hidden,
                WorkingDirectory = workDir
            };
            return Process.Start(psi);
        }
    }

    internal static class CoverArtCache
    {
        private static readonly object LockObj = new object();
        private static readonly Dictionary<string, Bitmap> Cache = new Dictionary<string, Bitmap>(StringComparer.Ordinal);
        private static readonly Queue<string> Order = new Queue<string>();
        private static readonly HashSet<string> InFlight = new HashSet<string>(StringComparer.Ordinal);
        private const int MaxEntries = 48;

        public static bool IsAllowedCoverUrl(string url)
        {
            if (string.IsNullOrEmpty(url)) return false;
            return url.StartsWith("https://i.scdn.co/", StringComparison.OrdinalIgnoreCase)
                || url.StartsWith("https://mosaic.scdn.co/", StringComparison.OrdinalIgnoreCase);
        }

        public static Bitmap TryGetCached(string url)
        {
            if (!IsAllowedCoverUrl(url)) return null;
            lock (LockObj)
            {
                Bitmap bmp;
                return Cache.TryGetValue(url, out bmp) ? bmp : null;
            }
        }

        public static void FetchAsync(string url, Action<string, Bitmap> onLoaded)
        {
            if (!IsAllowedCoverUrl(url)) return;
            lock (LockObj)
            {
                Bitmap existing;
                if (Cache.TryGetValue(url, out existing))
                {
                    if (onLoaded != null) onLoaded(url, existing);
                    return;
                }
                if (InFlight.Contains(url)) return;
                InFlight.Add(url);
            }

            ThreadPool.QueueUserWorkItem(_ =>
            {
                Bitmap result = null;
                try
                {
                    var req = (HttpWebRequest)WebRequest.Create(url);
                    req.Timeout = 2500;
                    req.ReadWriteTimeout = 2500;
                    req.KeepAlive = true;
                    req.Proxy = null; // Прямое подключение без задержки автопоиска прокси Windows (WPAD)
                    req.UserAgent = "SpotifyQuickAddTray/1.0";
                    using (var resp = (HttpWebResponse)req.GetResponse())
                    using (var stream = resp.GetResponseStream())
                    {
                        if (stream != null)
                        {
                            using (var mem = new MemoryStream())
                            {
                                stream.CopyTo(mem);
                                mem.Position = 0;
                                using (var raw = Image.FromStream(mem))
                                {
                                    // HUD рисует обложку 96×96 — храним с запасом под чёткость
                                    var thumb = new Bitmap(120, 120);
                                    using (var g = Graphics.FromImage(thumb))
                                    {
                                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                                        g.SmoothingMode = SmoothingMode.AntiAlias;
                                        g.PixelOffsetMode = PixelOffsetMode.HighQuality;
                                        g.DrawImage(raw, 0, 0, 120, 120);
                                    }
                                    result = thumb;
                                }
                            }
                        }
                    }
                }
                catch { }

                lock (LockObj)
                {
                    InFlight.Remove(url);
                    if (result != null && !Cache.ContainsKey(url))
                    {
                        if (Order.Count >= MaxEntries)
                        {
                            string oldest = Order.Dequeue();
                            Cache.Remove(oldest);
                        }
                        Cache[url] = result;
                        Order.Enqueue(url);
                    }
                }

                if (result != null && onLoaded != null)
                {
                    onLoaded(url, result);
                }
            });
        }
    }

    // Что показать в HUD
    internal sealed class HudData
    {
        public string Kind = "music";   // music, next, prev, play, pause, like, dislike, add, dup, volume, info, warn, error
        public string Header = "";
        public string Title = "";
        public string Artist = "";
        public string Album = "";
        public string CoverUrl = "";
        public Image Cover;
        public Color Accent = Color.FromArgb(30, 215, 96);
        public int DurationMs;
        public int PositionMs = -1;
        public bool Playing = true;
        public int Volume = -1;          // 0..100 — вместо полосы трека рисуется громкость
        public bool Muted;
    }

    // HUD в стиле AIMP: крупная обложка, название, артист, альбом и живая полоса прогресса.
    // Слоистое окно (per-pixel alpha): скруглённые углы, мягкая тень, плавное появление.
    // Не забирает фокус и пропускает клики — поверх безрамочных игр.
    internal sealed class NowPlayingHudForm : Form
    {
        private const int ShadowSize = 14;
        private const int PanelW = 456;
        private const int PanelH = 128;
        private const int Radius = 16;
        private const int CoverSize = 96;
        private const int ScreenMargin = 18;
        private const int FadeInMs = 180;
        private const int FadeOutMs = 320;
        private const float HudScale = 0.8f;         // HUD компактнее макета: всё рисуется в масштабе
        private const int PanelAlpha = 178;        // прозрачность фона плашки (0..255)

        private readonly System.Windows.Forms.Timer _timer;
        private HudData _data = new HudData();
        private int _holdMs = 3600;
        private int _phase;              // 0 скрыт, 1 появление, 2 показ, 3 затухание
        private DateTime _phaseStart;
        private DateTime _shownAt;
        private DateTime _lastRender;
        private double _alpha;
        private int _slide;
        public string Corner = "top-right";

        public NowPlayingHudForm()
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            Width = (int)Math.Ceiling((PanelW + ShadowSize * 2) * HudScale);
            Height = (int)Math.Ceiling((PanelH + ShadowSize * 2) * HudScale);
            _timer = new System.Windows.Forms.Timer();
            _timer.Interval = 15;
            _timer.Tick += OnTick;
        }

        protected override bool ShowWithoutActivation
        {
            get { return true; }
        }

        protected override CreateParams CreateParams
        {
            get
            {
                CreateParams cp = base.CreateParams;
                cp.ExStyle |= NativeMethods.WS_EX_LAYERED
                            | NativeMethods.WS_EX_TOPMOST
                            | NativeMethods.WS_EX_TOOLWINDOW
                            | NativeMethods.WS_EX_NOACTIVATE
                            | NativeMethods.WS_EX_TRANSPARENT;
                return cp;
            }
        }

        public void ShowHud(HudData data, int holdMs)
        {
            _data = data ?? new HudData();
            _holdMs = Math.Max(800, holdMs);
            _shownAt = DateTime.UtcNow;
            if (_phase == 0 || _phase == 3)
            {
                if (_phase == 0) _alpha = 0;
                _phase = 1;
                _phaseStart = DateTime.UtcNow.AddMilliseconds(-_alpha * FadeInMs);
            }
            else if (_phase == 2) // при _phase == 1 карточка доплывёт сама: иначе застыла бы полупрозрачной
            {
                _phase = 2;
                _phaseStart = DateTime.UtcNow;
            }
            if (!Visible) Show();
            Render();
            _timer.Start();
        }

        public void UpdateCoverIfMatching(string url, Image cover)
        {
            if (_phase != 0 && cover != null && !string.IsNullOrEmpty(url) && string.Equals(_data.CoverUrl, url, StringComparison.Ordinal))
            {
                _data.Cover = cover;
                Render();
            }
        }

        private void OnTick(object sender, EventArgs e)
        {
            DateTime now = DateTime.UtcNow;
            double t = (now - _phaseStart).TotalMilliseconds;
            if (_phase == 1)
            {
                double k = Math.Min(1.0, t / FadeInMs);
                _alpha = k;
                _slide = (int)Math.Round((1 - EaseOut(k)) * 12);
                if (k >= 1.0)
                {
                    _phase = 2;
                    _phaseStart = now;
                    _slide = 0;
                }
                Render();
            }
            else if (_phase == 2)
            {
                if (t >= _holdMs)
                {
                    _phase = 3;
                    _phaseStart = now;
                }
                else if (HasLiveProgress() && (now - _lastRender).TotalMilliseconds >= 250)
                {
                    Render();
                }
            }
            else if (_phase == 3)
            {
                _alpha = Math.Max(0.0, 1.0 - t / FadeOutMs);
                if (_alpha <= 0.0)
                {
                    _phase = 0;
                    _timer.Stop();
                    Hide();
                    return;
                }
                Render();
            }
            else
            {
                _timer.Stop();
            }
        }

        private static double EaseOut(double k)
        {
            return 1 - Math.Pow(1 - k, 3);
        }

        private bool HasLiveProgress()
        {
            return _data.Volume < 0 && _data.DurationMs > 0 && _data.PositionMs >= 0 && _data.Playing;
        }

        private Point ComputeLocation()
        {
            Rectangle wa = Screen.PrimaryScreen.WorkingArea;
            int inset = ScreenMargin - (int)(ShadowSize * HudScale);
            bool right = Corner.EndsWith("right");
            bool top = Corner.StartsWith("top");
            int x = right ? wa.Right - Width - inset : wa.Left + inset;
            int y = top ? wa.Top + inset - _slide : wa.Bottom - Height - inset + _slide;
            return new Point(x, y);
        }

        private void Render()
        {
            if (!IsHandleCreated) return;
            _lastRender = DateTime.UtcNow;
            Point loc = ComputeLocation();
            using (var bmp = new Bitmap(Width, Height, System.Drawing.Imaging.PixelFormat.Format32bppArgb))
            {
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    PaintHud(g);
                }
                ApplyLayered(bmp, loc, (byte)Math.Max(0, Math.Min(255, (int)Math.Round(_alpha * 255))));
            }
        }

        private void ApplyLayered(Bitmap bmp, Point loc, byte alpha)
        {
            IntPtr screenDc = NativeMethods.GetDC(IntPtr.Zero);
            IntPtr memDc = NativeMethods.CreateCompatibleDC(screenDc);
            IntPtr hBitmap = IntPtr.Zero;
            IntPtr oldBitmap = IntPtr.Zero;
            try
            {
                hBitmap = bmp.GetHbitmap(Color.FromArgb(0));
                oldBitmap = NativeMethods.SelectObject(memDc, hBitmap);
                var size = new NativeMethods.SIZE(bmp.Width, bmp.Height);
                var src = new NativeMethods.POINT(0, 0);
                var dst = new NativeMethods.POINT(loc.X, loc.Y);
                var blend = new NativeMethods.BLENDFUNCTION();
                blend.BlendOp = NativeMethods.AC_SRC_OVER;
                blend.BlendFlags = 0;
                blend.SourceConstantAlpha = alpha;
                blend.AlphaFormat = NativeMethods.AC_SRC_ALPHA;
                NativeMethods.UpdateLayeredWindow(Handle, screenDc, ref dst, ref size, memDc, ref src, 0, ref blend, NativeMethods.ULW_ALPHA);
            }
            catch { }
            finally
            {
                NativeMethods.ReleaseDC(IntPtr.Zero, screenDc);
                if (hBitmap != IntPtr.Zero)
                {
                    NativeMethods.SelectObject(memDc, oldBitmap);
                    NativeMethods.DeleteObject(hBitmap);
                }
                NativeMethods.DeleteDC(memDc);
            }
        }

        private static GraphicsPath RoundedRect(RectangleF r, float radius)
        {
            float d = Math.Min(radius * 2, Math.Min(r.Width, r.Height));
            var path = new GraphicsPath();
            path.AddArc(r.X, r.Y, d, d, 180, 90);
            path.AddArc(r.Right - d, r.Y, d, d, 270, 90);
            path.AddArc(r.Right - d, r.Bottom - d, d, d, 0, 90);
            path.AddArc(r.X, r.Bottom - d, d, d, 90, 90);
            path.CloseFigure();
            return path;
        }

        private static string FormatTime(int ms)
        {
            if (ms < 0) ms = 0;
            int total = ms / 1000;
            return (total / 60) + ":" + (total % 60).ToString("00");
        }

        private void PaintHud(Graphics g)
        {
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.InterpolationMode = InterpolationMode.HighQualityBicubic;
            g.PixelOffsetMode = PixelOffsetMode.HighQuality;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
            g.Clear(Color.Transparent);
            g.ScaleTransform(HudScale, HudScale);

            Color accent = _data.Accent;
            var panel = new RectangleF(ShadowSize, ShadowSize, PanelW, PanelH);

            // мягкая тень
            for (int i = ShadowSize; i >= 2; i -= 2)
            {
                var sr = new RectangleF(panel.X - i + 2, panel.Y - i + 5, panel.Width + i * 2 - 4, panel.Height + i * 2 - 6);
                using (GraphicsPath sp = RoundedRect(sr, Radius + i))
                using (var sb = new SolidBrush(Color.FromArgb(5, 0, 0, 0)))
                {
                    g.FillPath(sb, sp);
                }
            }

            using (GraphicsPath path = RoundedRect(panel, Radius))
            {
                using (var bg = new LinearGradientBrush(panel, Color.FromArgb(PanelAlpha, 28, 30, 36), Color.FromArgb(PanelAlpha, 15, 16, 20), LinearGradientMode.Vertical))
                {
                    g.FillPath(bg, path);
                }
                using (var tint = new LinearGradientBrush(panel, Color.FromArgb(48, accent), Color.FromArgb(0, accent), LinearGradientMode.Horizontal))
                {
                    g.FillPath(tint, path);
                }
                using (var border = new Pen(Color.FromArgb(38, 255, 255, 255), 1f))
                {
                    g.DrawPath(border, path);
                }
            }

            // обложка
            var cover = new RectangleF(panel.X + 16, panel.Y + (PanelH - CoverSize) / 2f, CoverSize, CoverSize);
            using (GraphicsPath cp = RoundedRect(cover, 10))
            {
                if (_data.Cover != null)
                {
                    GraphicsState st = g.Save();
                    g.SetClip(cp);
                    try { g.DrawImage(_data.Cover, cover); } catch { }
                    g.Restore(st);
                }
                else
                {
                    using (var cb = new LinearGradientBrush(cover, Color.FromArgb(255, Blend(accent, Color.Black, 0.35)), Color.FromArgb(255, Blend(accent, Color.Black, 0.8)), LinearGradientMode.ForwardDiagonal))
                    {
                        g.FillPath(cb, cp);
                    }
                    float s = CoverSize * 0.42f;
                    DrawKindIcon(g, _data.Kind, new RectangleF(cover.X + (CoverSize - s) / 2, cover.Y + (CoverSize - s) / 2, s, s), Color.FromArgb(235, 255, 255, 255));
                }
                using (var cpen = new Pen(Color.FromArgb(46, 255, 255, 255), 1f))
                {
                    g.DrawPath(cpen, cp);
                }
            }

            float tx = cover.Right + 16;
            float tw = panel.Right - 18 - tx;
            using (var accentBrush = new SolidBrush(Lighten(accent)))
            using (var whiteBrush = new SolidBrush(Color.FromArgb(250, 255, 255, 255)))
            using (var artistBrush = new SolidBrush(Color.FromArgb(225, 226, 230, 236)))
            using (var dimBrush = new SolidBrush(Color.FromArgb(150, 210, 214, 222)))
            {
                // строка-заголовок: иконка действия + текст
                DrawKindIcon(g, _data.Kind, new RectangleF(tx, panel.Y + 14, 12, 12), Lighten(accent));
                DrawCrispText(g, (_data.Header ?? "").ToUpperInvariant(), "Segoe UI", 8.4f, FontStyle.Bold, accentBrush, new RectangleF(tx + 18, panel.Y + 10, tw - 18, 20), StringAlignment.Near);

                DrawCrispText(g, _data.Title ?? "", "Segoe UI Semibold", 13.2f, FontStyle.Bold, whiteBrush, new RectangleF(tx - 2, panel.Y + 30, tw + 2, 28), StringAlignment.Near);
                if (!string.IsNullOrEmpty(_data.Artist))
                    DrawCrispText(g, _data.Artist, "Segoe UI", 10.2f, FontStyle.Regular, artistBrush, new RectangleF(tx - 1, panel.Y + 57, tw + 1, 22), StringAlignment.Near);
                if (!string.IsNullOrEmpty(_data.Album))
                    DrawCrispText(g, _data.Album, "Segoe UI", 8.8f, FontStyle.Regular, dimBrush, new RectangleF(tx - 1, panel.Y + 77, tw + 1, 18), StringAlignment.Near);

                // нижняя полоса: громкость или прогресс трека
                float barY = panel.Y + PanelH - 22;
                float barX = tx;
                float labelW = 76;
                float barW = tw - labelW - 8;
                double frac = -1;
                string label = "";
                if (_data.Volume >= 0)
                {
                    frac = _data.Muted ? 0 : _data.Volume / 100.0;
                    label = _data.Muted ? "без звука" : _data.Volume + "%";
                }
                else if (_data.DurationMs > 0 && _data.PositionMs >= 0)
                {
                    int pos = _data.PositionMs;
                    if (_data.Playing) pos += (int)(DateTime.UtcNow - _shownAt).TotalMilliseconds;
                    pos = Math.Min(pos, _data.DurationMs);
                    frac = pos / (double)_data.DurationMs;
                    label = FormatTime(pos) + " / " + FormatTime(_data.DurationMs);
                }
                if (frac >= 0)
                {
                    var track = new RectangleF(barX, barY, barW, 4);
                    using (GraphicsPath tp = RoundedRect(track, 2))
                    using (var tb = new SolidBrush(Color.FromArgb(46, 255, 255, 255)))
                    {
                        g.FillPath(tb, tp);
                    }
                    float fw = (float)(barW * Math.Max(0, Math.Min(1, frac)));
                    if (fw >= 2)
                    {
                        using (GraphicsPath fp = RoundedRect(new RectangleF(barX, barY, fw, 4), 2))
                        using (var fb = new SolidBrush(Lighten(accent)))
                        {
                            g.FillPath(fb, fp);
                        }
                    }
                    DrawCrispText(g, label, "Segoe UI", 8.2f, FontStyle.Regular, dimBrush, new RectangleF(barX + barW + 4, barY - 8, labelW + 4, 20), StringAlignment.Far);
                }
            }
        }

        // Текст рисуется прямо в пикселях окна, а не через ScaleTransform(HudScale): при дробном масштабе
        // буквы вставали между пикселями и сглаживание их «мылило». Шрифт уменьшается заранее,
        // строка ставится на целый пиксель, без сдвига PixelOffsetMode.HighQuality на полпикселя.
        private static void DrawCrispText(Graphics g, string text, string family, float designSize, FontStyle style, Brush brush, RectangleF designRect, StringAlignment align)
        {
            if (string.IsNullOrEmpty(text)) return;
            GraphicsState st = g.Save();
            try
            {
                g.ResetTransform();
                g.PixelOffsetMode = PixelOffsetMode.None;
                g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.AntiAliasGridFit;
                g.TextContrast = 0;
                using (var font = new Font(family, designSize * HudScale, style, GraphicsUnit.Point))
                using (var fmt = new StringFormat(StringFormatFlags.NoWrap))
                {
                    fmt.Trimming = StringTrimming.EllipsisCharacter;
                    fmt.Alignment = align;
                    fmt.LineAlignment = StringAlignment.Near;
                    float h = font.GetHeight(g);
                    float x = (float)Math.Round(designRect.X * HudScale);
                    float w = (float)Math.Floor(designRect.Width * HudScale);
                    float y = (float)Math.Round(designRect.Y * HudScale + (designRect.Height * HudScale - h) / 2f);
                    g.DrawString(text, font, brush, new RectangleF(x, y, w, (float)Math.Ceiling(h) + 1), fmt);
                }
            }
            finally
            {
                g.Restore(st);
            }
        }

        private static Color Blend(Color a, Color b, double k)
        {
            return Color.FromArgb(
                (int)(a.R + (b.R - a.R) * k),
                (int)(a.G + (b.G - a.G) * k),
                (int)(a.B + (b.B - a.B) * k));
        }

        private static Color Lighten(Color c)
        {
            return Blend(c, Color.White, 0.18);
        }

        // Маленькие векторные иконки: шрифтовые эмодзи в GDI+ на прозрачном фоне рисуются квадратиками
        private static void DrawKindIcon(Graphics g, string kind, RectangleF r, Color color)
        {
            float x = r.X, y = r.Y, w = r.Width, h = r.Height;
            float cx = x + w / 2, cy = y + h / 2;
            float stroke = Math.Max(1.6f, w / 7f);
            using (var brush = new SolidBrush(color))
            using (var pen = new Pen(color, stroke))
            {
                pen.StartCap = LineCap.Round;
                pen.EndCap = LineCap.Round;
                pen.LineJoin = LineJoin.Round;
                switch (kind)
                {
                    case "play":
                        g.FillPolygon(brush, new[] { new PointF(x + w * 0.2f, y), new PointF(x + w * 0.95f, cy), new PointF(x + w * 0.2f, y + h) });
                        break;
                    case "pause":
                        g.FillRectangle(brush, x + w * 0.15f, y, w * 0.25f, h);
                        g.FillRectangle(brush, x + w * 0.6f, y, w * 0.25f, h);
                        break;
                    case "next":
                        g.FillPolygon(brush, new[] { new PointF(x, y), new PointF(x + w * 0.72f, cy), new PointF(x, y + h) });
                        g.FillRectangle(brush, x + w * 0.76f, y, w * 0.2f, h);
                        break;
                    case "prev":
                        g.FillPolygon(brush, new[] { new PointF(x + w, y), new PointF(x + w * 0.28f, cy), new PointF(x + w, y + h) });
                        g.FillRectangle(brush, x + w * 0.04f, y, w * 0.2f, h);
                        break;
                    case "like":
                        using (var heart = new GraphicsPath())
                        {
                            var top = new PointF(cx, y + h * 0.28f);
                            var bottom = new PointF(cx, y + h * 0.95f);
                            var left = new PointF(x + w * 0.02f, y + h * 0.36f);
                            var right = new PointF(x + w * 0.98f, y + h * 0.36f);
                            heart.AddBezier(top, new PointF(cx - w * 0.08f, y - h * 0.08f), new PointF(x - w * 0.06f, y + h * 0.02f), left);
                            heart.AddBezier(left, new PointF(x + w * 0.06f, y + h * 0.62f), new PointF(cx - w * 0.2f, y + h * 0.78f), bottom);
                            heart.AddBezier(bottom, new PointF(cx + w * 0.2f, y + h * 0.78f), new PointF(x + w * 0.94f, y + h * 0.62f), right);
                            heart.AddBezier(right, new PointF(x + w * 1.06f, y + h * 0.02f), new PointF(cx + w * 0.08f, y - h * 0.08f), top);
                            heart.CloseFigure();
                            g.FillPath(brush, heart);
                        }
                        break;
                    case "dislike":
                    case "error":
                        g.DrawLine(pen, x + w * 0.15f, y + h * 0.15f, x + w * 0.85f, y + h * 0.85f);
                        g.DrawLine(pen, x + w * 0.85f, y + h * 0.15f, x + w * 0.15f, y + h * 0.85f);
                        break;
                    case "add":
                        g.DrawLines(pen, new[] { new PointF(x + w * 0.08f, y + h * 0.55f), new PointF(x + w * 0.38f, y + h * 0.85f), new PointF(x + w * 0.92f, y + h * 0.18f) });
                        break;
                    case "dup":
                        g.DrawRectangle(pen, x + w * 0.08f, y + h * 0.3f, w * 0.6f, h * 0.6f);
                        g.DrawLines(pen, new[] { new PointF(x + w * 0.3f, y + h * 0.1f), new PointF(x + w * 0.92f, y + h * 0.1f), new PointF(x + w * 0.92f, y + h * 0.7f) });
                        break;
                    case "volume":
                        g.FillPolygon(brush, new[] {
                            new PointF(x, y + h * 0.35f), new PointF(x + w * 0.25f, y + h * 0.35f), new PointF(x + w * 0.55f, y + h * 0.05f),
                            new PointF(x + w * 0.55f, y + h * 0.95f), new PointF(x + w * 0.25f, y + h * 0.65f), new PointF(x, y + h * 0.65f) });
                        g.DrawArc(pen, x + w * 0.42f, y + h * 0.25f, w * 0.35f, h * 0.5f, -55, 110);
                        g.DrawArc(pen, x + w * 0.42f, y + h * 0.05f, w * 0.58f, h * 0.9f, -55, 110);
                        break;
                    case "warn":
                    case "info":
                        g.DrawEllipse(pen, x + stroke / 2, y + stroke / 2, w - stroke, h - stroke);
                        if (kind == "warn")
                        {
                            g.DrawLine(pen, cx, y + h * 0.28f, cx, y + h * 0.56f);
                            g.FillEllipse(brush, cx - stroke * 0.6f, y + h * 0.7f, stroke * 1.2f, stroke * 1.2f);
                        }
                        else
                        {
                            g.FillEllipse(brush, cx - stroke * 0.6f, y + h * 0.24f, stroke * 1.2f, stroke * 1.2f);
                            g.DrawLine(pen, cx, y + h * 0.46f, cx, y + h * 0.74f);
                        }
                        break;
                    default: // music
                        g.FillEllipse(brush, x + w * 0.05f, y + h * 0.62f, w * 0.42f, h * 0.36f);
                        g.FillEllipse(brush, x + w * 0.55f, y + h * 0.5f, w * 0.42f, h * 0.36f);
                        g.FillRectangle(brush, x + w * 0.37f, y + h * 0.08f, stroke * 0.9f, h * 0.72f);
                        g.FillRectangle(brush, x + w * 0.87f, y - h * 0.02f, stroke * 0.9f, h * 0.7f);
                        g.FillPolygon(brush, new[] { new PointF(x + w * 0.37f, y + h * 0.08f), new PointF(x + w * 0.87f + stroke * 0.9f, y - h * 0.02f), new PointF(x + w * 0.87f + stroke * 0.9f, y + h * 0.2f), new PointF(x + w * 0.37f, y + h * 0.3f) });
                        break;
                }
            }
        }
    }

    // Окно записи новой комбинации клавиш
    internal sealed class HotkeyCaptureForm : Form
    {
        public uint CapturedModifiers { get; private set; }
        public uint CapturedVirtualKey { get; private set; }

        private readonly Label _previewLabel;
        private readonly Button _saveButton;

        public HotkeyCaptureForm(string actionTitle, uint currentModifiers, uint currentVk)
        {
            CapturedModifiers = currentModifiers;
            CapturedVirtualKey = currentVk;

            Text = "Горячая клавиша: " + actionTitle;
            FormBorderStyle = FormBorderStyle.FixedDialog;
            MaximizeBox = false;
            MinimizeBox = false;
            StartPosition = FormStartPosition.CenterScreen;
            KeyPreview = true;
            ClientSize = new Size(420, 185);
            BackColor = Color.FromArgb(24, 24, 27);
            ForeColor = Color.White;

            var infoLabel = new Label
            {
                Text = "Нажми новую клавишу для «" + actionTitle + "»\n(например: F7, F10, Num +, Page Up, Ctrl + Alt + →):",
                Location = new Point(20, 18),
                Size = new Size(380, 40),
                Font = new Font("Segoe UI", 9.5f),
                ForeColor = Color.FromArgb(210, 214, 220)
            };

            _previewLabel = new Label
            {
                Text = AppConfig.FormatCombo(currentModifiers, currentVk),
                Location = new Point(20, 68),
                Size = new Size(380, 44),
                TextAlign = ContentAlignment.MiddleCenter,
                Font = new Font("Segoe UI Semibold", 13f, FontStyle.Bold),
                BackColor = Color.FromArgb(36, 39, 44),
                ForeColor = Color.FromArgb(30, 215, 96)
            };

            _saveButton = new Button
            {
                Text = "Сохранить",
                DialogResult = DialogResult.OK,
                Location = new Point(214, 132),
                Size = new Size(92, 34),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(30, 215, 96),
                ForeColor = Color.Black,
                Font = new Font("Segoe UI Semibold", 9.5f, FontStyle.Bold)
            };
            _saveButton.FlatAppearance.BorderSize = 0;

            var cancelButton = new Button
            {
                Text = "Отмена",
                DialogResult = DialogResult.Cancel,
                Location = new Point(314, 132),
                Size = new Size(86, 34),
                FlatStyle = FlatStyle.Flat,
                BackColor = Color.FromArgb(52, 55, 60),
                ForeColor = Color.White,
                Font = new Font("Segoe UI", 9.5f)
            };
            cancelButton.FlatAppearance.BorderSize = 0;

            Controls.Add(infoLabel);
            Controls.Add(_previewLabel);
            Controls.Add(_saveButton);
            Controls.Add(cancelButton);
        }

        protected override void OnKeyDown(KeyEventArgs e)
        {
            e.SuppressKeyPress = true;
            e.Handled = true;

            Keys key = e.KeyCode;
            if (key == Keys.ControlKey || key == Keys.ShiftKey || key == Keys.Menu ||
                key == Keys.LWin || key == Keys.RWin || key == Keys.None)
            {
                return;
            }

            uint mods = 0;
            if (e.Control) mods |= NativeMethods.MOD_CONTROL;
            if (e.Alt) mods |= NativeMethods.MOD_ALT;
            if (e.Shift) mods |= NativeMethods.MOD_SHIFT;

            // Одиночные буквы/цифры/пробел без модификаторов не разрешаем, чтобы не мешать чату и скиллам в играх
            bool isSafeSingleKey = (key >= Keys.F1 && key <= Keys.F24) ||
                                   (key >= Keys.NumPad0 && key <= Keys.Divide) ||
                                   key == Keys.Insert || key == Keys.Delete ||
                                   key == Keys.Home || key == Keys.End ||
                                   key == Keys.Prior || key == Keys.Next ||
                                   key == Keys.Pause || key == Keys.Scroll ||
                                   key == Keys.OemOpenBrackets || key == Keys.OemCloseBrackets ||
                                   key == Keys.OemPipe || key == Keys.Oemplus || key == Keys.OemMinus;

            if (mods == 0 && !isSafeSingleKey)
            {
                _previewLabel.ForeColor = Color.FromArgb(255, 170, 60);
                _previewLabel.Text = "Выбери F1-F12 / Num / PgUp или добавь Ctrl/Alt/Shift";
                return;
            }

            CapturedModifiers = mods;
            CapturedVirtualKey = (uint)key;

            var parts = new List<string>();
            if ((mods & NativeMethods.MOD_CONTROL) != 0) parts.Add("Ctrl");
            if ((mods & NativeMethods.MOD_ALT) != 0) parts.Add("Alt");
            if ((mods & NativeMethods.MOD_SHIFT) != 0) parts.Add("Shift");
            parts.Add(AppConfig.KeyToFriendlyName(key));

            _previewLabel.ForeColor = Color.FromArgb(30, 215, 96);
            _previewLabel.Text = string.Join(" + ", parts.ToArray());
        }
    }

    // Локальный сервер (127.0.0.1) с поддержкой WebSocket (RFC 6455) и HTTP Long-Polling Fallback
    internal sealed class LocalBridgeServer : IDisposable
    {
        private readonly int _port;
        private TcpListener _listener;
        private volatile bool _running;
        // Защита от зависших/лишних соединений: Spotify держит 1 WebSocket + редкие HTTP-запросы
        public const int MaxClients = 32;
        public const int IoTimeoutMs = 10000;
        private int _activeClients;
        private readonly List<Stream> _wsClients = new List<Stream>();
        private readonly object _wsLock = new object();

        private readonly object _pollLock = new object();
        // Номер команды стартует с «секунд с 2024-01-01», а не с 0: после перезапуска агента
        // он гарантированно больше последнего номера, который запомнил Spotify (HTTP-fallback),
        // и новые хоткеи не игнорируются.
        private int _commandSeq = (int)Math.Max(0, (DateTime.UtcNow - new DateTime(2024, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalSeconds);
        private string _lastCommandAction = "none";
        private DateTime _lastHttpSeenUtc = DateTime.MinValue;

        private readonly JavaScriptSerializer _json = new JavaScriptSerializer();

        public event Action<Dictionary<string, object>> MessageReceived;
        public event Action<bool> ConnectionStateChanged;

        public LocalBridgeServer(int port)
        {
            _port = port;
        }

        public bool IsSpotifyConnected
        {
            get
            {
                lock (_wsLock)
                {
                    if (_wsClients.Count > 0) return true;
                }
                return (DateTime.UtcNow - _lastHttpSeenUtc).TotalSeconds < 35;
            }
        }

        public void Start()
        {
            _running = true;
            // Порт мог ещё не освободиться (агент только что перезапущен) — ждём до ~10 с
            for (int attempt = 0; ; attempt++)
            {
                try
                {
                    _listener = new TcpListener(IPAddress.Loopback, _port);
                    _listener.Start();
                    break;
                }
                catch (SocketException ex)
                {
                    if (ex.SocketErrorCode != SocketError.AddressAlreadyInUse || attempt >= 14) throw;
                    Thread.Sleep(700);
                }
            }
            // Сокет не наследуется дочерними процессами (spicetify, установщик обновления):
            // иначе после остановки агента они держат порт и новый агент не может стартовать.
            try { NativeMethods.SetHandleInformation(_listener.Server.Handle, NativeMethods.HANDLE_FLAG_INHERIT, 0); } catch { }
            var acceptThread = new Thread(AcceptLoop) { IsBackground = true, Name = "SQA_BridgeAccept" };
            acceptThread.Start();
        }

        public bool SendCommand(string action)
        {
            int seq;
            lock (_pollLock)
            {
                _commandSeq++;
                seq = _commandSeq;
            }

            string payload = _json.Serialize(new Dictionary<string, object>
            {
                { "seq", seq },
                { "action", action },
                { "sentAt", (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds }
            });

            if (BroadcastWebSocket(payload))
                return true;

            lock (_pollLock)
            {
                _lastCommandAction = action;
                Monitor.PulseAll(_pollLock);
            }
            return IsSpotifyConnected;
        }

        private bool BroadcastWebSocket(string text)
        {
            byte[] frame = EncodeWebSocketTextFrame(text);
            bool sentAny = false;

            lock (_wsLock)
            {
                for (int i = _wsClients.Count - 1; i >= 0; i--)
                {
                    try
                    {
                        _wsClients[i].Write(frame, 0, frame.Length);
                        _wsClients[i].Flush();
                        sentAny = true;
                    }
                    catch
                    {
                        try { _wsClients[i].Close(); } catch { }
                        _wsClients.RemoveAt(i);
                    }
                }
            }
            return sentAny;
        }

        private void AcceptLoop()
        {
            while (_running)
            {
                try
                {
                    TcpClient client = _listener.AcceptTcpClient();
                    if (Interlocked.Increment(ref _activeClients) > MaxClients)
                    {
                        Interlocked.Decrement(ref _activeClients);
                        try { client.Close(); } catch { }
                        continue;
                    }
                    // Свой поток на соединение (их не больше MaxClients): в пуле потоков на 2 ядрах
                    // соединения ждали очереди, и 10-секундный таймаут начинался с опозданием
                    var worker = new Thread(() =>
                    {
                        try { HandleClient(client); }
                        finally { Interlocked.Decrement(ref _activeClients); }
                    }) { IsBackground = true, Name = "SQA_BridgeClient" };
                    worker.Start();
                }
                catch
                {
                    if (!_running) break;
                }
            }
        }

        private void HandleClient(TcpClient client)
        {
            using (client)
            {
                try
                {
                    // Заголовки и тело должны прийти за 10 с, иначе соединение закрывается (не висит вечно)
                    client.ReceiveTimeout = IoTimeoutMs;
                    client.SendTimeout = IoTimeoutMs;
                    NetworkStream stream = client.GetStream();
                    string headerBlock = ReadHttpHeaders(stream);
                    if (string.IsNullOrEmpty(headerBlock)) return;

                    string[] lines = headerBlock.Split(new[] { "\r\n" }, StringSplitOptions.None);
                    if (lines.Length == 0) return;

                    string[] reqParts = lines[0].Split(' ');
                    if (reqParts.Length < 2) return;
                    string method = reqParts[0].ToUpperInvariant();
                    string rawPath = reqParts[1];

                    var headers = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
                    for (int i = 1; i < lines.Length; i++)
                    {
                        int colon = lines[i].IndexOf(':');
                        if (colon > 0)
                        {
                            headers[lines[i].Substring(0, colon).Trim()] = lines[i].Substring(colon + 1).Trim();
                        }
                    }

                    // Безопасность: принимаем запросы только от клиента Spotify (xpui).
                    // Браузер не даёт сайтам подделать Origin, поэтому чужие страницы
                    // (включая no-cors fetch и WebSocket) получат 403.
                    string origin;
                    headers.TryGetValue("Origin", out origin);
                    if (!IsAllowedOrigin(origin))
                    {
                        LogRejectedOrigin(origin, rawPath);
                        WriteForbidden(stream);
                        return;
                    }

                    string upgrade;
                    string wsKey;
                    if (headers.TryGetValue("Upgrade", out upgrade) &&
                        upgrade.Equals("websocket", StringComparison.OrdinalIgnoreCase) &&
                        headers.TryGetValue("Sec-WebSocket-Key", out wsKey))
                    {
                        client.ReceiveTimeout = 0; // WebSocket Spotify может молчать сколько угодно
                        HandleWebSocketSession(stream, wsKey);
                        return;
                    }

                    HandleHttpRequest(stream, method, rawPath, headers);
                }
                catch { }
            }
        }

        private const string AllowedOrigin = "https://xpui.app.spotify.com";

        private static bool IsAllowedOrigin(string origin)
        {
            return origin != null && string.Equals(origin, AllowedOrigin, StringComparison.Ordinal);
        }

        private static void WriteForbidden(Stream stream)
        {
            byte[] body = Encoding.UTF8.GetBytes("{\"error\":\"forbidden\"}");
            string h = "HTTP/1.1 403 Forbidden\r\nContent-Type: application/json; charset=utf-8\r\nContent-Length: " + body.Length + "\r\nConnection: close\r\n\r\n";
            byte[] hb = Encoding.ASCII.GetBytes(h);
            stream.Write(hb, 0, hb.Length);
            stream.Write(body, 0, body.Length);
            stream.Flush();
        }

        private static readonly object _rejectLogLock = new object();

        private static void LogRejectedOrigin(string origin, string path)
        {
            try
            {
                string dir = Path.GetDirectoryName(Application.ExecutablePath);
                string file = Path.Combine(dir, "rejected.log");
                lock (_rejectLogLock)
                {
                    if (File.Exists(file) && new FileInfo(file).Length > 16 * 1024) File.WriteAllText(file, "");
                    string o = origin == null ? "<none>" : origin;
                    if (o.Length > 120) o = o.Substring(0, 120);
                    string p = path == null ? "" : (path.Length > 60 ? path.Substring(0, 60) : path);
                    File.AppendAllText(file, DateTime.Now.ToString("HH:mm:ss") + " origin=" + o + " path=" + p + "\r\n", Encoding.UTF8);
                }
            }
            catch { }
        }

        private void HandleWebSocketSession(NetworkStream stream, string wsKey)
        {
            string acceptKey;
            using (SHA1 sha1 = SHA1.Create())
            {
                byte[] hash = sha1.ComputeHash(Encoding.ASCII.GetBytes(wsKey.Trim() + "258EAFA5-E914-47DA-95CA-C5AB0DC85B11"));
                acceptKey = Convert.ToBase64String(hash);
            }

            string response =
                "HTTP/1.1 101 Switching Protocols\r\n" +
                "Upgrade: websocket\r\n" +
                "Connection: Upgrade\r\n" +
                "Sec-WebSocket-Accept: " + acceptKey + "\r\n\r\n";

            byte[] respBytes = Encoding.ASCII.GetBytes(response);
            stream.Write(respBytes, 0, respBytes.Length);
            stream.Flush();

            lock (_wsLock)
            {
                _wsClients.Add(stream);
            }
            RaiseConnectionChanged();

            try
            {
                while (_running)
                {
                    int b0 = stream.ReadByte();
                    if (b0 < 0) break;
                    int b1 = stream.ReadByte();
                    if (b1 < 0) break;

                    int opcode = b0 & 0x0F;
                    bool masked = (b1 & 0x80) != 0;
                    long payloadLen = b1 & 0x7F;

                    if (payloadLen == 126)
                    {
                        byte[] ext = ReadExact(stream, 2);
                        payloadLen = (ext[0] << 8) | ext[1];
                    }
                    else if (payloadLen == 127)
                    {
                        byte[] ext = ReadExact(stream, 8);
                        payloadLen = 0;
                        for (int i = 0; i < 8; i++) payloadLen = (payloadLen << 8) | ext[i];
                    }

                    if (payloadLen < 0 || payloadLen > 1024 * 1024) break;

                    byte[] maskKey = masked ? ReadExact(stream, 4) : null;
                    byte[] payload = ReadExact(stream, (int)payloadLen);

                    if (masked && maskKey != null)
                    {
                        for (int i = 0; i < payload.Length; i++)
                            payload[i] ^= maskKey[i % 4];
                    }

                    if (opcode == 0x8) // Close
                    {
                        break;
                    }
                    if (opcode == 0x9) // Ping -> Pong
                    {
                        byte[] pong = EncodeWebSocketFrame(0xA, payload);
                        lock (_wsLock)
                        {
                            stream.Write(pong, 0, pong.Length);
                            stream.Flush();
                        }
                        continue;
                    }
                    if (opcode == 0x1) // Text frame
                    {
                        string jsonStr = Encoding.UTF8.GetString(payload);
                        DispatchIncomingJson(jsonStr);
                    }
                }
            }
            catch { }
            finally
            {
                lock (_wsLock)
                {
                    _wsClients.Remove(stream);
                }
                RaiseConnectionChanged();
            }
        }

        private void HandleHttpRequest(NetworkStream stream, string method, string rawPath, Dictionary<string, string> headers)
        {
            if (method == "OPTIONS")
            {
                WriteHttpResponse(stream, "204 No Content", "text/plain", "");
                return;
            }

            bool wasConnected = IsSpotifyConnected;
            _lastHttpSeenUtc = DateTime.UtcNow;
            if (!wasConnected) RaiseConnectionChanged();

            int contentLen = 0;
            string clHeader;
            if (headers.TryGetValue("Content-Length", out clHeader))
                int.TryParse(clHeader, out contentLen);

            string body = "";
            if (contentLen > 0 && contentLen < 256 * 1024)
            {
                byte[] bodyBytes = ReadExact(stream, contentLen);
                body = Encoding.UTF8.GetString(bodyBytes);
            }

            string pathOnly = rawPath;
            string query = "";
            int qIdx = rawPath.IndexOf('?');
            if (qIdx >= 0)
            {
                pathOnly = rawPath.Substring(0, qIdx);
                query = rawPath.Substring(qIdx + 1);
            }

            if (pathOnly == "/ping")
            {
                WriteHttpResponse(stream, "200 OK", "application/json", "{\"ok\":true}");
                return;
            }

            if (pathOnly == "/state" || pathOnly == "/result")
            {
                if (!string.IsNullOrEmpty(body))
                    DispatchIncomingJson(body);
                WriteHttpResponse(stream, "200 OK", "application/json", "{\"ok\":true}");
                return;
            }

            if (pathOnly == "/poll")
            {
                int afterSeq = 0;
                foreach (string part in query.Split('&'))
                {
                    if (part.StartsWith("after="))
                        int.TryParse(part.Substring(6), out afterSeq);
                }

                int outSeq;
                string outAction;
                lock (_pollLock)
                {
                    if (_commandSeq <= afterSeq)
                    {
                        Monitor.Wait(_pollLock, 25000);
                    }
                    outSeq = _commandSeq;
                    outAction = _commandSeq > afterSeq ? _lastCommandAction : "none";
                }

                string json = _json.Serialize(new Dictionary<string, object>
                {
                    { "seq", outSeq },
                    { "action", outAction }
                });
                WriteHttpResponse(stream, "200 OK", "application/json", json);
                return;
            }

            WriteHttpResponse(stream, "404 Not Found", "application/json", "{\"error\":\"not_found\"}");
        }

        private void DispatchIncomingJson(string jsonStr)
        {
            try
            {
                var obj = _json.Deserialize<Dictionary<string, object>>(jsonStr);
                if (obj != null)
                {
                    var handler = MessageReceived;
                    if (handler != null) handler(obj);
                }
            }
            catch { }
        }

        private void RaiseConnectionChanged()
        {
            var handler = ConnectionStateChanged;
            if (handler != null) handler(IsSpotifyConnected);
        }

        private static string ReadHttpHeaders(NetworkStream stream)
        {
            var buf = new List<byte>(512);
            int matched = 0;
            byte[] endSeq = { 13, 10, 13, 10 }; // \r\n\r\n

            while (buf.Count < 16384)
            {
                int b = stream.ReadByte();
                if (b < 0) break;
                buf.Add((byte)b);
                if (b == endSeq[matched])
                {
                    matched++;
                    if (matched == 4)
                    {
                        return Encoding.ASCII.GetString(buf.ToArray(), 0, buf.Count - 4);
                    }
                }
                else
                {
                    matched = (b == endSeq[0]) ? 1 : 0;
                }
            }
            return null;
        }

        private static byte[] ReadExact(Stream stream, int length)
        {
            byte[] data = new byte[length];
            int offset = 0;
            while (offset < length)
            {
                int read = stream.Read(data, offset, length - offset);
                if (read <= 0) throw new EndOfStreamException();
                offset += read;
            }
            return data;
        }

        private static void WriteHttpResponse(Stream stream, string status, string contentType, string body)
        {
            byte[] bodyBytes = Encoding.UTF8.GetBytes(body ?? "");
            string headers =
                "HTTP/1.1 " + status + "\r\n" +
                "Content-Type: " + contentType + "; charset=utf-8\r\n" +
                "Content-Length: " + bodyBytes.Length + "\r\n" +
                "Access-Control-Allow-Origin: " + AllowedOrigin + "\r\n" +
                "Vary: Origin\r\n" +
                "Access-Control-Allow-Methods: GET, POST, OPTIONS\r\n" +
                "Access-Control-Allow-Headers: Content-Type\r\n" +
                "Access-Control-Allow-Private-Network: true\r\n" +
                "Connection: close\r\n\r\n";

            byte[] headerBytes = Encoding.ASCII.GetBytes(headers);
            stream.Write(headerBytes, 0, headerBytes.Length);
            if (bodyBytes.Length > 0)
                stream.Write(bodyBytes, 0, bodyBytes.Length);
            stream.Flush();
        }

        private static byte[] EncodeWebSocketTextFrame(string text)
        {
            return EncodeWebSocketFrame(0x1, Encoding.UTF8.GetBytes(text));
        }

        private static byte[] EncodeWebSocketFrame(byte opcode, byte[] payload)
        {
            using (var ms = new MemoryStream())
            {
                ms.WriteByte((byte)(0x80 | (opcode & 0x0F)));
                if (payload.Length < 126)
                {
                    ms.WriteByte((byte)payload.Length);
                }
                else if (payload.Length <= 65535)
                {
                    ms.WriteByte(126);
                    ms.WriteByte((byte)((payload.Length >> 8) & 0xFF));
                    ms.WriteByte((byte)(payload.Length & 0xFF));
                }
                else
                {
                    ms.WriteByte(127);
                    long len = payload.Length;
                    for (int i = 7; i >= 0; i--)
                        ms.WriteByte((byte)((len >> (8 * i)) & 0xFF));
                }
                ms.Write(payload, 0, payload.Length);
                return ms.ToArray();
            }
        }

        public void Dispose()
        {
            _running = false;
            try { if (_listener != null) _listener.Stop(); } catch { }
            lock (_wsLock)
            {
                foreach (var s in _wsClients)
                {
                    try { s.Close(); } catch { }
                }
                _wsClients.Clear();
            }
            lock (_pollLock)
            {
                Monitor.PulseAll(_pollLock);
            }
        }
    }

    internal sealed class TrayAppContext : ApplicationContext
    {
        private const string AUTORUN_KEY = @"Software\Microsoft\Windows\CurrentVersion\Run";
        private const string AUTORUN_VALUE_NAME = "SpotifyQuickAddTray";

        private readonly SynchronizationContext _uiContext;
        private readonly AppConfig _config;
        private readonly HotkeyWindow _hotkeyWindow;
        private readonly LocalBridgeServer _server;
        private readonly NowPlayingHudForm _hud;
        private readonly NotifyIcon _trayIcon;

        private readonly Icon _onlineIcon;
        private readonly Icon _offlineIcon;

        private readonly ToolStripMenuItem _statusMenuItem;
        private readonly ToolStripMenuItem _playlistMenuItem;
        private readonly ToolStripMenuItem _addNowMenuItem;
        private readonly ToolStripMenuItem _pickPlaylistMenuItem;
        private readonly Dictionary<int, ToolStripMenuItem> _hotkeyMenuItems = new Dictionary<int, ToolStripMenuItem>();
        private readonly ToolStripMenuItem _autoHudMenuItem;
        private readonly ToolStripMenuItem _autoHudFocusMenuItem;
        private readonly List<ToolStripMenuItem> _cornerMenuItems = new List<ToolStripMenuItem>();
        private readonly ToolStripMenuItem _soundMenuItem;
        private readonly ToolStripMenuItem _overlayMenuItem;
        private readonly ToolStripMenuItem _autorunMenuItem;
        private readonly ToolStripMenuItem _repairSpicetifyMenuItem;
        private readonly System.Windows.Forms.Timer _spicetifyWatchdogTimer;
        private bool _isRepairingSpicetify = false;
        private bool _notifiedSpicetifyReset = false;

        private readonly ToolStripMenuItem _updateNowMenuItem;     // «⬆ Обновить до X» — виден, только когда есть новая версия
        private readonly ToolStripMenuItem _updateCheckMenuItem;
        private readonly ToolStripMenuItem _updateAutoMenuItem;
        private readonly ToolStripMenuItem _updateVersionMenuItem;
        private readonly System.Windows.Forms.Timer _updateTimer;
        private ReleaseInfo _availableUpdate;
        private string _notifiedUpdateVersion = "";
        private bool _isCheckingUpdate = false;
        private bool _isUpdating = false;

        private readonly string _exeDir;
        private string _targetPlaylistName = "";
        private Dictionary<string, object> _lastState; // что играет — чтобы ответить на F7, не дожидаясь Spotify

        private void WriteLog(string line)
        {
            try
            {
                string logPath = Path.Combine(_exeDir, "quickadd.log");
                var fi = new FileInfo(logPath);
                if (fi.Exists && fi.Length > 65536)
                    File.WriteAllText(logPath, "", Encoding.UTF8);
                File.AppendAllText(logPath, DateTime.Now.ToString("HH:mm:ss.fff") + " " + line + Environment.NewLine, Encoding.UTF8);
            }
            catch { }
        }

        public TrayAppContext(string[] args)
        {
            _uiContext = SynchronizationContext.Current ?? new WindowsFormsSynchronizationContext();

            _exeDir = Path.GetDirectoryName(Application.ExecutablePath) ?? AppDomain.CurrentDomain.BaseDirectory;
            string exeDir = _exeDir;
            WriteLog("Tray agent started. Args=" + string.Join(" ", args));
            _config = new AppConfig(Path.Combine(exeDir, "config.ini"));

            _onlineIcon = BuildBoltTrayIcon(Color.FromArgb(30, 215, 96), Color.Black);
            _offlineIcon = BuildBoltTrayIcon(Color.FromArgb(110, 115, 122), Color.White);

            _hud = new NowPlayingHudForm();
            _hud.Corner = _config.HudCorner;

            var menu = new ContextMenuStrip();

            _statusMenuItem = new ToolStripMenuItem("⚪ Ожидание подключения Spotify...") { Enabled = false };
            _playlistMenuItem = new ToolStripMenuItem("Плейлист: не выбран") { Enabled = false };

            _addNowMenuItem = new ToolStripMenuItem("⚡ Добавить текущий трек сейчас", null, (_, __) => TriggerSpotifyAction("quick_add"));
            _addNowMenuItem.Font = new Font(menu.Font, FontStyle.Bold);

            var nextNowMenuItem = new ToolStripMenuItem("⏭ Следующий трек", null, (_, __) => TriggerSpotifyAction("next_track"));
            var prevNowMenuItem = new ToolStripMenuItem("⏮ Предыдущий трек", null, (_, __) => TriggerSpotifyAction("prev_track"));
            var playPauseNowMenuItem = new ToolStripMenuItem("⏯ Пауза / Воспроизведение", null, (_, __) => TriggerSpotifyAction("toggle_play"));
            var likeNowMenuItem = new ToolStripMenuItem("♥ Больше такого (волна / лайк)", null, (_, __) => TriggerSpotifyAction("wave_like"));
            var dislikeNowMenuItem = new ToolStripMenuItem("✕ Не то (волна / пропустить)", null, (_, __) => TriggerSpotifyAction("wave_dislike"));

            _pickPlaylistMenuItem = new ToolStripMenuItem("🎵 Выбрать целевой плейлист в Spotify...", null, (_, __) =>
            {
                if (!_server.SendCommand("open_settings"))
                {
                    ShowFeedback("Spotify не подключён", "Открой Spotify с установленным расширением Quick Add", Color.FromArgb(233, 20, 41), false);
                }
            });

            var hotkeysRootMenu = new ToolStripMenuItem("⌨ Горячие клавиши (в игре)");
            foreach (HotkeySlot slot in _config.Hotkeys)
            {
                int slotId = slot.Id;
                var item = new ToolStripMenuItem("", null, (_, __) => OpenHotkeyDialog(slotId));
                _hotkeyMenuItems[slotId] = item;
                if (slotId == HotkeyWindow.ID_LIKE || slotId == HotkeyWindow.ID_VOLUME_UP)
                    hotkeysRootMenu.DropDownItems.Add(new ToolStripSeparator());
                hotkeysRootMenu.DropDownItems.Add(item);
            }

            _soundMenuItem = new ToolStripMenuItem("🔊 Звуковой сигнал при добавлении", null, (_, __) =>
            {
                _config.SoundEnabled = !_config.SoundEnabled;
                _soundMenuItem.Checked = _config.SoundEnabled;
                _config.Save();
            }) { Checked = _config.SoundEnabled };

            var hudRootMenu = new ToolStripMenuItem("🖥 HUD поверх игр");
            _overlayMenuItem = new ToolStripMenuItem("Показывать при действиях хоткеями", null, (_, __) =>
            {
                _config.OverlayEnabled = !_config.OverlayEnabled;
                _overlayMenuItem.Checked = _config.OverlayEnabled;
                _config.Save();
            }) { Checked = _config.OverlayEnabled };
            _autoHudMenuItem = new ToolStripMenuItem("Показывать при каждой смене трека", null, (_, __) =>
            {
                _config.AutoHudEnabled = !_config.AutoHudEnabled;
                _autoHudMenuItem.Checked = _config.AutoHudEnabled;
                _autoHudFocusMenuItem.Enabled = _config.AutoHudEnabled;
                _config.Save();
            }) { Checked = _config.AutoHudEnabled };
            _autoHudFocusMenuItem = new ToolStripMenuItem("…кроме моментов, когда Spotify на экране", null, (_, __) =>
            {
                _config.AutoHudSkipWhenSpotifyFocused = !_config.AutoHudSkipWhenSpotifyFocused;
                _autoHudFocusMenuItem.Checked = _config.AutoHudSkipWhenSpotifyFocused;
                _config.Save();
            }) { Checked = _config.AutoHudSkipWhenSpotifyFocused, Enabled = _config.AutoHudEnabled };
            var cornerMenu = new ToolStripMenuItem("Угол экрана");
            string[][] corners =
            {
                new[] { "top-right", "↗ Справа сверху" },
                new[] { "bottom-right", "↘ Справа снизу" },
                new[] { "top-left", "↖ Слева сверху" },
                new[] { "bottom-left", "↙ Слева снизу" }
            };
            foreach (string[] c in corners)
            {
                string cornerId = c[0];
                var ci = new ToolStripMenuItem(c[1], null, (_, __) => SetHudCorner(cornerId)) { Checked = _config.HudCorner == cornerId, Tag = cornerId };
                _cornerMenuItems.Add(ci);
                cornerMenu.DropDownItems.Add(ci);
            }
            var previewHudMenuItem = new ToolStripMenuItem("Показать пример", null, (_, __) => PreviewHud());
            hudRootMenu.DropDownItems.Add(_overlayMenuItem);
            hudRootMenu.DropDownItems.Add(_autoHudMenuItem);
            hudRootMenu.DropDownItems.Add(_autoHudFocusMenuItem);
            hudRootMenu.DropDownItems.Add(new ToolStripSeparator());
            hudRootMenu.DropDownItems.Add(cornerMenu);
            hudRootMenu.DropDownItems.Add(previewHudMenuItem);

            _autorunMenuItem = new ToolStripMenuItem("🚀 Запускать вместе с Windows", null, (_, __) => ToggleAutorun())
            {
                Checked = IsAutorunEnabled()
            };

            _repairSpicetifyMenuItem = new ToolStripMenuItem("🔄 Проверить / починить Spicetify", null, (_, __) => RepairSpicetifyAsync(true));

            _updateNowMenuItem = new ToolStripMenuItem("⬆ Обновить SpotiFeatures", null, (_, __) => InstallUpdate()) { Visible = false };
            _updateNowMenuItem.Font = new Font(menu.Font, FontStyle.Bold);
            var updatesRootMenu = new ToolStripMenuItem("⬆ Обновления");
            _updateVersionMenuItem = new ToolStripMenuItem("Установлена версия " + InstalledVersion()) { Enabled = false };
            _updateCheckMenuItem = new ToolStripMenuItem("🔎 Проверить сейчас", null, (_, __) => CheckForUpdateAsync(true));
            _updateAutoMenuItem = new ToolStripMenuItem("Проверять автоматически (раз в день)", null, (_, __) =>
            {
                _config.UpdateCheckEnabled = !_config.UpdateCheckEnabled;
                _updateAutoMenuItem.Checked = _config.UpdateCheckEnabled;
                _config.Save();
                if (_config.UpdateCheckEnabled) CheckForUpdateAsync(false);
            }) { Checked = _config.UpdateCheckEnabled };
            var releasesPageMenuItem = new ToolStripMenuItem("Что нового (страница релизов)", null, (_, __) => OpenReleasesPage());
            updatesRootMenu.DropDownItems.Add(_updateVersionMenuItem);
            updatesRootMenu.DropDownItems.Add(_updateCheckMenuItem);
            updatesRootMenu.DropDownItems.Add(_updateAutoMenuItem);
            updatesRootMenu.DropDownItems.Add(releasesPageMenuItem);

            var exitMenuItem = new ToolStripMenuItem("Выход", null, (_, __) => ExitApplication());

            menu.Items.Add(_updateNowMenuItem);
            menu.Items.Add(_statusMenuItem);
            menu.Items.Add(_playlistMenuItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(_addNowMenuItem);
            menu.Items.Add(nextNowMenuItem);
            menu.Items.Add(prevNowMenuItem);
            menu.Items.Add(playPauseNowMenuItem);
            menu.Items.Add(likeNowMenuItem);
            menu.Items.Add(dislikeNowMenuItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(_pickPlaylistMenuItem);
            menu.Items.Add(hotkeysRootMenu);
            menu.Items.Add(_repairSpicetifyMenuItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(_soundMenuItem);
            menu.Items.Add(hudRootMenu);
            menu.Items.Add(_autorunMenuItem);
            menu.Items.Add(updatesRootMenu);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(exitMenuItem);

            _trayIcon = new NotifyIcon
            {
                Icon = _offlineIcon,
                ContextMenuStrip = menu,
                Visible = true,
                Text = "Spotify Quick Add"
            };
            _trayIcon.DoubleClick += (_, __) => TriggerSpotifyAction("quick_add");

            _hotkeyWindow = new HotkeyWindow();
            _hotkeyWindow.HotkeyPressed += OnGlobalHotkeyPressed;
            bool hkOk = RegisterAllHotkeys();

            _server = new LocalBridgeServer(_config.Port);
            _server.ConnectionStateChanged += connected =>
            {
                _uiContext.Post(_ => UpdateConnectionUi(connected), null);
            };
            _server.MessageReceived += msg =>
            {
                _uiContext.Post(_ => HandlePluginMessage(msg), null);
            };

            try
            {
                _server.Start();
            }
            catch (Exception ex)
            {
                MessageBox.Show(
                    "Не удалось запустить локальный мост на порту " + _config.Port + ":\n" + ex.Message,
                    "Spotify Quick Add",
                    MessageBoxButtons.OK,
                    MessageBoxIcon.Error
                );
            }

            UpdateConnectionUi(false);

            // Авто-проверка слетевшего Spicetify после автообновления Spotify (при старте и каждые 30 минут)
            _spicetifyWatchdogTimer = new System.Windows.Forms.Timer();
            _spicetifyWatchdogTimer.Interval = 6000;
            _spicetifyWatchdogTimer.Tick += (_, __) =>
            {
                _spicetifyWatchdogTimer.Interval = 30 * 60 * 1000;
                CheckSpicetifyHealth();
            };
            _spicetifyWatchdogTimer.Start();

            // Проверка обновлений: через 90 с после старта, потом раз в сутки
            _updateTimer = new System.Windows.Forms.Timer();
            _updateTimer.Interval = 90 * 1000;
            _updateTimer.Tick += (_, __) =>
            {
                _updateTimer.Interval = 24 * 60 * 60 * 1000;
                if (_config.UpdateCheckEnabled) CheckForUpdateAsync(false);
            };
            _updateTimer.Start();

            string installed = InstalledVersion();
            bool justUpdated = !string.IsNullOrEmpty(_config.LastRunVersion) && UpdateChecker.CompareVersions(installed, _config.LastRunVersion) > 0;
            if (_config.LastRunVersion != installed)
            {
                _config.LastRunVersion = installed;
                _config.Save();
            }
            if (justUpdated)
            {
                WriteLog("Updated to " + installed);
                ShowFeedback("✓ SpotiFeatures обновлён до " + installed, "Что нового — в трее: Обновления → Что нового", Color.FromArgb(30, 215, 96), false);
            }

            bool silentStart = Array.Exists(args, a => a.Equals("--silent", StringComparison.OrdinalIgnoreCase));
            if (!silentStart && !justUpdated)
            {
                ShowFeedback(
                    "⚡ Spotify Quick Add активен (" + _config.FormatHotkey() + ")",
                    hkOk ? "Нажми хоткей прямо в игре, чтобы сохранить трек" : "Хоткей занят другой программой — смени в трее",
                    hkOk ? Color.FromArgb(30, 215, 96) : Color.FromArgb(255, 164, 43),
                    false
                );
            }
        }

        private bool RegisterAllHotkeys()
        {
            foreach (HotkeySlot slot in _config.Hotkeys)
            {
                slot.Registered = _hotkeyWindow.Register(slot.Id, slot.Modifiers, slot.VirtualKey);
                ToolStripMenuItem item;
                if (_hotkeyMenuItems.TryGetValue(slot.Id, out item))
                {
                    item.Text = (slot.Registered ? slot.MenuIcon + " " + slot.Title + ": " : "⚠ " + slot.Title + " (занят): ")
                        + AppConfig.FormatCombo(slot.Modifiers, slot.VirtualKey);
                }
            }
            return _config.Slot(HotkeyWindow.ID_QUICK_ADD).Registered;
        }

        private void OnGlobalHotkeyPressed(int id)
        {
            HotkeySlot slot = _config.Slot(id);
            if (slot != null) TriggerSpotifyAction(slot.Action);
        }

        private void SetHudCorner(string corner)
        {
            if (!AppConfig.IsValidCorner(corner)) return;
            _config.HudCorner = corner;
            _config.Save();
            _hud.Corner = corner;
            foreach (ToolStripMenuItem ci in _cornerMenuItems)
            {
                ci.Checked = string.Equals((string)ci.Tag, corner, StringComparison.Ordinal);
            }
            PreviewHud();
        }

        private void PreviewHud()
        {
            var d = new HudData();
            d.Kind = "music";
            d.Header = "Сейчас играет";
            d.Title = "Так выглядит HUD";
            d.Artist = "SpotiFeatures";
            d.Album = "Обложка, артист, альбом и время трека";
            d.Accent = Color.FromArgb(30, 215, 96);
            d.DurationMs = 215000;
            d.PositionMs = 64000;
            d.Playing = true;
            ShowHud(d, false, 3600);
        }

        private void TriggerSpotifyAction(string action)
        {
            WriteLog("TriggerSpotifyAction=" + action + " SpotifyConnected=" + _server.IsSpotifyConnected);
            if (!_server.IsSpotifyConnected)
            {
                if (_config.SoundEnabled) ChimePlayer.PlayError();
                ShowFeedback(
                    "⚠ Spotify не подключён",
                    "Запусти Spotify с применённым расширением Spicetify",
                    Color.FromArgb(233, 20, 41),
                    false
                );
                return;
            }

            _server.SendCommand(action);
            if (action == "quick_add") ShowAdding();
        }

        // Нажатие видно сразу, даже если Spotify под нагрузкой ответит не скоро
        private void ShowAdding()
        {
            ShowHud(BuildAddingHud(_lastState, _targetPlaylistName), true, 8000);
        }

        internal static HudData BuildAddingHud(Dictionary<string, object> state, string playlist)
        {
            var d = new HudData();
            d.Kind = "music";
            d.Header = !string.IsNullOrEmpty(playlist) ? "Добавляю в «" + playlist + "»…" : "Добавляю…";
            d.Title = GetStr(state, "title");
            d.Artist = GetStr(state, "artist");
            d.Album = GetStr(state, "album");
            if (string.IsNullOrEmpty(d.Title)) d.Title = GetStr(state, "currentTrack");
            if (string.IsNullOrEmpty(d.Title)) d.Title = "Текущий трек";
            d.CoverUrl = GetStr(state, "cover");
            d.Accent = Color.FromArgb(56, 189, 248);
            return d;
        }

        // Сколько шло добавление по шагам: ожидание Spotify, проверка на повтор, запись
        internal static string FormatTimings(Dictionary<string, object> msg)
        {
            var sb = new StringBuilder();
            string[] keys = { "waitMs", "checkMs", "addMs" };
            foreach (string key in keys)
            {
                int ms = GetInt(msg, key, -1);
                if (ms >= 0) sb.Append(' ').Append(key).Append('=').Append(ms);
            }
            return sb.ToString();
        }

        private void HandlePluginMessage(Dictionary<string, object> msg)
        {
            string type = GetStr(msg, "type");
            WriteLog("PluginMsg type=" + type + " status=" + GetStr(msg, "status") + " playlist=" + GetStr(msg, "playlist") + " track=" + GetStr(msg, "track") + " msg=" + GetStr(msg, "message") + " cur=" + GetStr(msg, "currentTrack") + FormatTimings(msg));
            if (type == "state")
            {
                _targetPlaylistName = GetStr(msg, "playlist");
                _lastState = msg;
                string stateCover = GetStr(msg, "cover");
                if (CoverArtCache.IsAllowedCoverUrl(stateCover))
                {
                    CoverArtCache.FetchAsync(stateCover, null);
                }
                object prefetchObj;
                if (msg != null && msg.TryGetValue("prefetchCovers", out prefetchObj) && prefetchObj is System.Collections.IEnumerable)
                {
                    foreach (object item in (System.Collections.IEnumerable)prefetchObj)
                    {
                        string u = item != null ? item.ToString() : "";
                        if (CoverArtCache.IsAllowedCoverUrl(u))
                        {
                            CoverArtCache.FetchAsync(u, null);
                        }
                    }
                }
                UpdateConnectionUi(_server.IsSpotifyConnected);
                return;
            }

            if (type == "result")
            {
                string status = GetStr(msg, "status");
                string playlist = GetStr(msg, "playlist");
                string message = GetStr(msg, "message");
                if (status == "busy") return; // F7 нажали ещё раз, пока трек добавляется: «Добавляю…» уже на экране

                if (!string.IsNullOrEmpty(playlist))
                {
                    _targetPlaylistName = playlist;
                    UpdateConnectionUi(true);
                }

                HudData d = BuildHudData(msg);
                if (status == "playback")
                {
                    d.Accent = Color.FromArgb(56, 189, 248);
                    if (string.IsNullOrEmpty(d.Header)) d.Header = "Плеер";
                    ShowHud(d, true, 3200);
                }
                else if (status == "nowplaying")
                {
                    if (!_config.AutoHudEnabled) return;
                    if (_config.AutoHudSkipWhenSpotifyFocused && IsSpotifyForeground()) return;
                    d.Accent = Color.FromArgb(30, 215, 96);
                    if (string.IsNullOrEmpty(d.Header)) d.Header = "Сейчас играет";
                    ShowHud(d, false, 4200);
                }
                else if (status == "feedback")
                {
                    d.Accent = d.Kind == "dislike" ? Color.FromArgb(241, 94, 108) : Color.FromArgb(236, 72, 153);
                    ShowHud(d, true, 3200);
                }
                else if (status == "volume")
                {
                    d.Accent = Color.FromArgb(56, 189, 248);
                    ShowHud(d, true, 1800);
                }
                else if (status == "added")
                {
                    if (_config.SoundEnabled) ChimePlayer.PlayAdded();
                    d.Kind = "add";
                    d.Header = "Добавлено в «" + playlist + "»";
                    d.Accent = Color.FromArgb(30, 215, 96);
                    ShowHud(d, true, 3200);
                }
                else if (status == "duplicate")
                {
                    if (_config.SoundEnabled) ChimePlayer.PlayDuplicate();
                    d.Kind = "dup";
                    d.Header = "Уже есть в «" + playlist + "»";
                    d.Accent = Color.FromArgb(255, 164, 43);
                    ShowHud(d, true, 3200);
                }
                else
                {
                    if (_config.SoundEnabled) ChimePlayer.PlayError();
                    var err = new HudData();
                    err.Kind = "warn";
                    err.Header = "Quick Add";
                    err.Title = !string.IsNullOrEmpty(message) ? message : "Не удалось выполнить действие";
                    err.Accent = Color.FromArgb(233, 20, 41);
                    ShowHud(err, true, 3200);
                }
            }
        }

        private static HudData BuildHudData(Dictionary<string, object> msg)
        {
            var d = new HudData();
            string kind = GetStr(msg, "kind");
            if (!string.IsNullOrEmpty(kind)) d.Kind = kind;
            d.Header = StripLeadingSymbols(GetStr(msg, "header"));
            d.Title = GetStr(msg, "title");
            d.Artist = GetStr(msg, "artist");
            d.Album = GetStr(msg, "album");
            if (string.IsNullOrEmpty(d.Title)) d.Title = GetStr(msg, "track"); // старый формат: «Артист — Трек»
            d.CoverUrl = GetStr(msg, "cover");
            d.DurationMs = GetInt(msg, "durationMs", 0);
            d.PositionMs = GetInt(msg, "positionMs", -1);
            d.Playing = GetBool(msg, "playing", true);
            d.Volume = GetInt(msg, "volume", -1);
            d.Muted = GetBool(msg, "muted", false);
            if (d.Kind == "volume" && d.Volume >= 0)
            {
                // для громкости крупно — уровень, ниже — что играет
                string trackLine = !string.IsNullOrEmpty(d.Artist) ? d.Artist + " — " + d.Title : d.Title;
                d.Title = d.Muted ? "Без звука" : "Громкость " + d.Volume + "%";
                d.Artist = trackLine;
                d.Album = "";
            }
            if (string.IsNullOrEmpty(d.Title)) d.Title = "Spotify";
            return d;
        }

        private static bool IsSpotifyForeground()
        {
            try
            {
                IntPtr h = NativeMethods.GetForegroundWindow();
                if (h == IntPtr.Zero) return false;
                uint pid;
                NativeMethods.GetWindowThreadProcessId(h, out pid);
                if (pid == 0) return false;
                using (Process p = Process.GetProcessById((int)pid))
                {
                    return string.Equals(p.ProcessName, "Spotify", StringComparison.OrdinalIgnoreCase);
                }
            }
            catch
            {
                return false;
            }
        }

        // «⚠ Текст» → «Текст»: эмодзи в начале HUD рисует своими иконками
        private static string StripLeadingSymbols(string text)
        {
            if (string.IsNullOrEmpty(text)) return "";
            int i = 0;
            while (i < text.Length && !char.IsLetterOrDigit(text[i]) && text[i] != '«' && text[i] != '"') i++;
            return text.Substring(i).Trim();
        }

        private void ShowHud(HudData d, bool respectOverlaySetting, int holdMs)
        {
            if (respectOverlaySetting && !_config.OverlayEnabled)
                return;

            Bitmap cached = CoverArtCache.TryGetCached(d.CoverUrl);
            d.Cover = cached;
            _hud.Corner = _config.HudCorner;
            _hud.ShowHud(d, holdMs);

            if (cached == null && CoverArtCache.IsAllowedCoverUrl(d.CoverUrl))
            {
                CoverArtCache.FetchAsync(d.CoverUrl, (loadedUrl, bmp) =>
                {
                    _uiContext.Post(_ => _hud.UpdateCoverIfMatching(loadedUrl, bmp), null);
                });
            }
        }

        // Системные сообщения агента (подключение, хоткеи, Spicetify) — тем же HUD, без обложки
        private void ShowFeedback(string header, string subtext, Color accent, bool respectOverlaySetting, string coverUrl = "")
        {
            var d = new HudData();
            bool isError = accent.R > 200 && accent.G < 80;
            bool isWarn = accent.R > 200 && accent.G >= 80 && accent.G < 200 && accent.B < 100;
            d.Kind = isError ? "error" : isWarn ? "warn" : "info";
            d.Header = "SpotiFeatures";
            d.Title = StripLeadingSymbols(header);
            d.Artist = subtext ?? "";
            d.Accent = accent;
            d.CoverUrl = coverUrl ?? "";
            ShowHud(d, respectOverlaySetting, 3000);
        }

        private static string FindSpicetifyExe()
        {
            string[] candidates =
            {
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData), @"spicetify\spicetify.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), @"spicetify-cli\spicetify.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.UserProfile), @".spicetify\spicetify.exe"),
                Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData), @"spicetify\spicetify.exe")
            };
            foreach (string c in candidates)
            {
                if (File.Exists(c)) return c;
            }
            return "";
        }

        private static bool IsSpicetifyPatched()
        {
            string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
            string extPath = Path.Combine(appData, @"Spotify\Apps\xpui\extensions\quickAddPlaylist.js");
            return File.Exists(extPath);
        }

        private void CheckSpicetifyHealth()
        {
            try
            {
                if (_server.IsSpotifyConnected || IsSpicetifyPatched())
                {
                    _notifiedSpicetifyReset = false;
                    _repairSpicetifyMenuItem.Text = "🔄 Проверить / починить Spicetify";
                    return;
                }

                string appData = Environment.GetFolderPath(Environment.SpecialFolder.ApplicationData);
                if (!File.Exists(Path.Combine(appData, @"Spotify\Spotify.exe"))) return;
                if (string.IsNullOrEmpty(FindSpicetifyExe())) return;

                _repairSpicetifyMenuItem.Text = "⚠ Починить Spicetify (слетел после обновления)";
                if (!_notifiedSpicetifyReset)
                {
                    _notifiedSpicetifyReset = true;
                    WriteLog("Spicetify watchdog detected missing patched extensions (Spotify likely updated).");
                    ShowFeedback(
                        "⚠ Spotify обновился — Spicetify слетел",
                        "ПКМ по иконке в трее → «Починить Spicetify»",
                        Color.FromArgb(255, 164, 43),
                        false
                    );
                }
            }
            catch { }
        }

        private void RepairSpicetifyAsync(bool userInitiated)
        {
            if (_isRepairingSpicetify) return;

            string exe = FindSpicetifyExe();
            if (string.IsNullOrEmpty(exe))
            {
                if (userInitiated)
                {
                    ShowFeedback("⚠ Spicetify не найден", "Установи Spicetify или запусти install.bat", Color.FromArgb(233, 20, 41), false);
                }
                return;
            }

            if (userInitiated && IsSpicetifyPatched())
            {
                ShowFeedback("✓ Spicetify в порядке", "Все расширения SpotiFeatures активны", Color.FromArgb(30, 215, 96), false);
                return;
            }

            _isRepairingSpicetify = true;
            _repairSpicetifyMenuItem.Enabled = false;
            _repairSpicetifyMenuItem.Text = "⏳ Восстановление Spicetify...";
            ShowFeedback("🔄 Восстановление Spicetify...", "Выполняю backup apply", Color.FromArgb(56, 189, 248), false);

            ThreadPool.QueueUserWorkItem(_ =>
            {
                bool ok = false;
                try
                {
                    var psi = new ProcessStartInfo
                    {
                        FileName = exe,
                        Arguments = "backup apply",
                        UseShellExecute = false,
                        CreateNoWindow = true,
                        RedirectStandardOutput = true,
                        RedirectStandardError = true
                    };
                    using (var proc = new Process())
                    {
                        proc.StartInfo = psi;
                        // Вывод обязательно вычитываем асинхронно: иначе при заполнении буфера
                        // канала (~4 КБ) spicetify заблокируется на записи и «зависнет».
                        var output = new StringBuilder();
                        DataReceivedEventHandler collect = (s, e) =>
                        {
                            if (e.Data == null) return;
                            lock (output)
                            {
                                if (output.Length < 8192) output.AppendLine(e.Data);
                            }
                        };
                        proc.OutputDataReceived += collect;
                        proc.ErrorDataReceived += collect;
                        proc.Start();
                        proc.BeginOutputReadLine();
                        proc.BeginErrorReadLine();

                        if (proc.WaitForExit(45000))
                        {
                            proc.WaitForExit(); // дождаться дочитывания вывода
                            ok = proc.ExitCode == 0 && IsSpicetifyPatched();
                            if (!ok)
                            {
                                lock (output) { WriteLog("RepairSpicetify exit=" + proc.ExitCode + " output: " + output); }
                            }
                        }
                        else
                        {
                            WriteLog("RepairSpicetify timeout (45s) — процесс spicetify завершён принудительно.");
                            try { proc.Kill(); } catch { }
                        }
                    }
                }
                catch (Exception ex)
                {
                    WriteLog("RepairSpicetify failed: " + ex.Message);
                }

                _uiContext.Post(__ =>
                {
                    _isRepairingSpicetify = false;
                    _repairSpicetifyMenuItem.Enabled = true;
                    _repairSpicetifyMenuItem.Text = ok ? "🔄 Проверить / починить Spicetify" : "⚠ Починить Spicetify";
                    if (ok)
                    {
                        _notifiedSpicetifyReset = false;
                        ShowFeedback("✓ Spicetify восстановлен", "Расширения снова работают", Color.FromArgb(30, 215, 96), false);
                    }
                    else
                    {
                        ShowFeedback("⚠ Не удалось починить Spicetify", "Попробуй запустить install.bat вручную", Color.FromArgb(233, 20, 41), false);
                    }
                }, null);
            });
        }

        // Версия, которую поставил установщик (version.txt рядом с exe), иначе — версия сборки exe
        private string InstalledVersion()
        {
            try
            {
                string p = Path.Combine(_exeDir, "version.txt");
                if (File.Exists(p))
                {
                    string v = File.ReadAllText(p, Encoding.UTF8).Trim();
                    if (UpdateChecker.ParseVersion(v) != null) return v;
                }
            }
            catch { }
            return UpdateChecker.BuiltVersion;
        }

        private void OpenReleasesPage()
        {
            string url = _availableUpdate != null ? _availableUpdate.PageUrl : UpdateChecker.PagePrefix + "releases";
            try { Process.Start(url); } catch { }
        }

        private void CheckForUpdateAsync(bool userInitiated)
        {
            if (_isCheckingUpdate || _isUpdating) return;
            _isCheckingUpdate = true;
            _updateCheckMenuItem.Enabled = false;
            _updateCheckMenuItem.Text = "⏳ Проверяю...";
            string installed = InstalledVersion();

            ThreadPool.QueueUserWorkItem(_ =>
            {
                ReleaseInfo info = null;
                string error = null;
                try { info = UpdateChecker.FetchLatest(); }
                catch (Exception ex) { error = ex.Message; }

                _uiContext.Post(__ =>
                {
                    _isCheckingUpdate = false;
                    _updateCheckMenuItem.Enabled = true;
                    _updateCheckMenuItem.Text = "🔎 Проверить сейчас";
                    _updateVersionMenuItem.Text = "Установлена версия " + installed;

                    if (error != null)
                    {
                        WriteLog("Update check failed: " + error);
                        if (userInitiated)
                            ShowFeedback("⚠ Не удалось проверить обновления", "Нет связи с GitHub — попробуй позже", Color.FromArgb(255, 164, 43), false);
                        return;
                    }

                    if (info != null && UpdateChecker.CompareVersions(info.Version, installed) > 0)
                    {
                        _availableUpdate = info;
                        _updateNowMenuItem.Text = "⬆ Обновить до " + info.Version;
                        _updateNowMenuItem.Visible = true;
                        if (userInitiated || _notifiedUpdateVersion != info.Version)
                        {
                            _notifiedUpdateVersion = info.Version;
                            WriteLog("Update available: " + info.Version + " (installed " + installed + ")");
                            ShowFeedback("⬆ Доступна SpotiFeatures " + info.Version, "ПКМ по иконке в трее → «Обновить до " + info.Version + "»", Color.FromArgb(56, 189, 248), false);
                        }
                    }
                    else
                    {
                        _availableUpdate = null;
                        _updateNowMenuItem.Visible = false;
                        if (userInitiated)
                            ShowFeedback("✓ Установлена последняя версия", "SpotiFeatures " + installed, Color.FromArgb(30, 215, 96), false);
                    }
                }, null);
            });
        }

        private void InstallUpdate()
        {
            ReleaseInfo info = _availableUpdate;
            if (info == null || _isUpdating) return;

            DialogResult answer = MessageBox.Show(
                "Установить SpotiFeatures " + info.Version + " (сейчас " + InstalledVersion() + ")?\n\n" +
                "Архив скачается с GitHub и будет проверен по контрольной сумме. " +
                "Spotify и этот агент перезапустятся, настройки сохранятся.",
                "Обновление SpotiFeatures",
                MessageBoxButtons.YesNo,
                MessageBoxIcon.Question);
            if (answer != DialogResult.Yes) return;

            _isUpdating = true;
            _updateNowMenuItem.Enabled = false;
            _updateNowMenuItem.Text = "⏳ Скачиваю " + info.Version + "...";
            ShowFeedback("⬆ Обновление до " + info.Version, "Скачиваю и проверяю архив...", Color.FromArgb(56, 189, 248), false);

            ThreadPool.QueueUserWorkItem(_ =>
            {
                string error = null;
                string log = "";
                try
                {
                    string workDir = Path.Combine(Path.GetTempPath(), "SpotiFeatures-update-" + info.Version);
                    if (Directory.Exists(workDir)) Directory.Delete(workDir, true);
                    Directory.CreateDirectory(workDir);
                    string zip = Path.Combine(workDir, info.AssetName);
                    UpdateChecker.DownloadVerified(info, zip);
                    WriteLog("Update " + info.Version + " downloaded, sha256 ok. Starting installer.");
                    _uiContext.Post(__ =>
                    {
                        _updateNowMenuItem.Text = "⏳ Устанавливаю " + info.Version + "...";
                        ShowFeedback("⬆ Устанавливаю " + info.Version, "Spotify перезапустится через несколько секунд", Color.FromArgb(56, 189, 248), false);
                    }, null);

                    log = Path.Combine(workDir, "install.log");
                    // Установщик остановит этот агент и запустит новый. Если мы дожили до конца —
                    // установка сорвалась раньше (например, нет Spicetify).
                    using (Process proc = UpdateChecker.StartInstall(zip, workDir, log))
                    {
                        if (!proc.WaitForExit(10 * 60 * 1000))
                            error = "установщик не завершился за 10 минут";
                        else if (proc.ExitCode != 0)
                            error = "установщик завершился с кодом " + proc.ExitCode;
                    }
                }
                catch (Exception ex)
                {
                    error = ex.Message;
                }

                _uiContext.Post(__ =>
                {
                    _isUpdating = false;
                    _updateNowMenuItem.Enabled = true;
                    _updateNowMenuItem.Text = "⬆ Обновить до " + info.Version;
                    if (error != null)
                    {
                        WriteLog("Update failed: " + error + (log != "" ? " (log: " + log + ")" : ""));
                        ShowFeedback("⚠ Обновление не удалось", error, Color.FromArgb(233, 20, 41), false);
                    }
                }, null);
            });
        }

        private void UpdateConnectionUi(bool connected)
        {
            _trayIcon.Icon = connected ? _onlineIcon : _offlineIcon;
            _statusMenuItem.Text = connected
                ? "🟢 Spotify подключён (готово к игре)"
                : "⚪ Ожидание запуска Spotify...";

            _playlistMenuItem.Text = !string.IsNullOrEmpty(_targetPlaylistName)
                ? "Плейлист: «" + _targetPlaylistName + "»"
                : "Плейлист: выбери в Spotify (кнопка ⚡)";

            string tip = "Spotify Quick Add [" + _config.FormatHotkey() + "]\n" +
                         (connected ? "Подключён" : "Ожидание Spotify") +
                         (!string.IsNullOrEmpty(_targetPlaylistName) ? " • " + _targetPlaylistName : "");
            if (tip.Length > 63) tip = tip.Substring(0, 62) + "…";
            _trayIcon.Text = tip;
        }

        private void OpenHotkeyDialog(int slotId)
        {
            HotkeySlot slot = _config.Slot(slotId);
            if (slot == null) return;

            _hotkeyWindow.Unregister(slotId);

            using (var dlg = new HotkeyCaptureForm(slot.Title, slot.Modifiers, slot.VirtualKey))
            {
                if (dlg.ShowDialog() == DialogResult.OK)
                {
                    uint newMod = dlg.CapturedModifiers;
                    uint newVk = dlg.CapturedVirtualKey;

                    if (_hotkeyWindow.Register(slotId, newMod, newVk))
                    {
                        slot.Modifiers = newMod;
                        slot.VirtualKey = newVk;
                        _config.Save();
                        RegisterAllHotkeys();
                        UpdateConnectionUi(_server.IsSpotifyConnected);
                        ShowFeedback(
                            "⌨ " + slot.Title + ": " + AppConfig.FormatCombo(newMod, newVk),
                            "Работает поверх Dota 2 и любых других игр",
                            Color.FromArgb(30, 215, 96),
                            false
                        );
                        return;
                    }

                    MessageBox.Show(
                        "Комбинация " + AppConfig.FormatCombo(newMod, newVk) + " уже занята другой программой в Windows.\nВыбери другую клавишу.",
                        "Spotify Quick Add",
                        MessageBoxButtons.OK,
                        MessageBoxIcon.Warning
                    );
                }
            }

            RegisterAllHotkeys();
        }

        private static bool IsAutorunEnabled()
        {
            try
            {
                using (RegistryKey rk = Registry.CurrentUser.OpenSubKey(AUTORUN_KEY, false))
                {
                    return rk != null && rk.GetValue(AUTORUN_VALUE_NAME) != null;
                }
            }
            catch { return false; }
        }

        private void ToggleAutorun()
        {
            try
            {
                using (RegistryKey rk = Registry.CurrentUser.OpenSubKey(AUTORUN_KEY, true))
                {
                    if (rk == null) return;
                    if (IsAutorunEnabled())
                    {
                        rk.DeleteValue(AUTORUN_VALUE_NAME, false);
                        _autorunMenuItem.Checked = false;
                    }
                    else
                    {
                        string cmd = "\"" + Application.ExecutablePath + "\" --silent";
                        rk.SetValue(AUTORUN_VALUE_NAME, cmd);
                        _autorunMenuItem.Checked = true;
                    }
                }
            }
            catch (Exception ex)
            {
                MessageBox.Show("Не удалось обновить автозапуск:\n" + ex.Message, "Spotify Quick Add");
            }
        }

        private static string GetStr(Dictionary<string, object> dict, string key)
        {
            object val;
            return dict != null && dict.TryGetValue(key, out val) && val != null ? val.ToString() : "";
        }

        private static int GetInt(Dictionary<string, object> dict, string key, int fallback)
        {
            object val;
            if (dict == null || !dict.TryGetValue(key, out val) || val == null) return fallback;
            try
            {
                double d = Convert.ToDouble(val, System.Globalization.CultureInfo.InvariantCulture);
                if (double.IsNaN(d) || double.IsInfinity(d)) return fallback;
                return (int)Math.Max(int.MinValue, Math.Min(int.MaxValue, Math.Round(d)));
            }
            catch
            {
                return fallback;
            }
        }

        private static bool GetBool(Dictionary<string, object> dict, string key, bool fallback)
        {
            object val;
            if (dict == null || !dict.TryGetValue(key, out val) || val == null) return fallback;
            if (val is bool) return (bool)val;
            bool b;
            return bool.TryParse(val.ToString(), out b) ? b : fallback;
        }

        private static Icon BuildBoltTrayIcon(Color circleColor, Color boltColor)
        {
            using (var bmp = new Bitmap(32, 32))
            {
                using (Graphics g = Graphics.FromImage(bmp))
                {
                    g.SmoothingMode = SmoothingMode.AntiAlias;
                    g.Clear(Color.Transparent);

                    using (var brush = new SolidBrush(circleColor))
                    {
                        g.FillEllipse(brush, 1, 1, 29, 29);
                    }

                    PointF[] bolt =
                    {
                        new PointF(18.5f, 5.5f),
                        new PointF(9.0f, 17.5f),
                        new PointF(15.5f, 17.5f),
                        new PointF(13.0f, 26.5f),
                        new PointF(23.0f, 14.5f),
                        new PointF(16.5f, 14.5f)
                    };
                    using (var boltBrush = new SolidBrush(boltColor))
                    {
                        g.FillPolygon(boltBrush, bolt);
                    }
                }

                IntPtr hIcon = bmp.GetHicon();
                try
                {
                    return (Icon)Icon.FromHandle(hIcon).Clone();
                }
                finally
                {
                    NativeMethods.DestroyIcon(hIcon);
                }
            }
        }

        private void ExitApplication()
        {
            _spicetifyWatchdogTimer.Stop();
            _spicetifyWatchdogTimer.Dispose();
            _updateTimer.Stop();
            _updateTimer.Dispose();
            _trayIcon.Visible = false;
            _hotkeyWindow.Dispose();
            _server.Dispose();
            _hud.Close();
            _onlineIcon.Dispose();
            _offlineIcon.Dispose();
            _trayIcon.Dispose();
            Application.Exit();
        }
    }
}
