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

                SetProcessDPIAwareSafe();
                EnableModernTlsSafe();
                Application.EnableVisualStyles();
                Application.SetCompatibleTextRenderingDefault(false);
                Application.Run(new TrayAppContext(args));
            }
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

    internal sealed class AppConfig
    {
        public uint Modifiers = 0;                 // Без модификаторов
        public uint VirtualKey = (uint)Keys.F7;    // F7

        // Глобальные хоткеи переключения треков (Next / Prev / Play-Pause)
        public uint NextModifiers = NativeMethods.MOD_CONTROL | NativeMethods.MOD_ALT; // Ctrl + Alt
        public uint NextVirtualKey = (uint)Keys.Right;                                 // →
        public uint PrevModifiers = NativeMethods.MOD_CONTROL | NativeMethods.MOD_ALT; // Ctrl + Alt
        public uint PrevVirtualKey = (uint)Keys.Left;                                  // ←
        public uint PlayPauseModifiers = NativeMethods.MOD_CONTROL | NativeMethods.MOD_ALT; // Ctrl + Alt
        public uint PlayPauseVirtualKey = (uint)Keys.Down;                                  // ↓

        public bool SoundEnabled = true;
        public bool OverlayEnabled = true;
        public int Port = 29741;

        private readonly string _path;

        public AppConfig(string path)
        {
            _path = path;
            Load();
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
                    if (key.Equals("Modifiers", StringComparison.OrdinalIgnoreCase) && uint.TryParse(val, out uVal))
                        Modifiers = uVal;
                    else if (key.Equals("VirtualKey", StringComparison.OrdinalIgnoreCase) && uint.TryParse(val, out uVal))
                        VirtualKey = uVal;
                    else if (key.Equals("NextModifiers", StringComparison.OrdinalIgnoreCase) && uint.TryParse(val, out uVal))
                        NextModifiers = uVal;
                    else if (key.Equals("NextVirtualKey", StringComparison.OrdinalIgnoreCase) && uint.TryParse(val, out uVal))
                        NextVirtualKey = uVal;
                    else if (key.Equals("PrevModifiers", StringComparison.OrdinalIgnoreCase) && uint.TryParse(val, out uVal))
                        PrevModifiers = uVal;
                    else if (key.Equals("PrevVirtualKey", StringComparison.OrdinalIgnoreCase) && uint.TryParse(val, out uVal))
                        PrevVirtualKey = uVal;
                    else if (key.Equals("PlayPauseModifiers", StringComparison.OrdinalIgnoreCase) && uint.TryParse(val, out uVal))
                        PlayPauseModifiers = uVal;
                    else if (key.Equals("PlayPauseVirtualKey", StringComparison.OrdinalIgnoreCase) && uint.TryParse(val, out uVal))
                        PlayPauseVirtualKey = uVal;
                    else if (key.Equals("SoundEnabled", StringComparison.OrdinalIgnoreCase) && bool.TryParse(val, out bVal))
                        SoundEnabled = bVal;
                    else if (key.Equals("OverlayEnabled", StringComparison.OrdinalIgnoreCase) && bool.TryParse(val, out bVal))
                        OverlayEnabled = bVal;
                    else if (key.Equals("Port", StringComparison.OrdinalIgnoreCase) && int.TryParse(val, out iVal) && iVal > 1024 && iVal < 65535)
                        Port = iVal;
                }
            }
            catch { }
        }

        public void Save()
        {
            try
            {
                var sb = new StringBuilder();
                sb.AppendLine("# Конфигурация Spotify Quick Add Tray Helper");
                sb.AppendLine("Modifiers=" + Modifiers);
                sb.AppendLine("VirtualKey=" + VirtualKey);
                sb.AppendLine("NextModifiers=" + NextModifiers);
                sb.AppendLine("NextVirtualKey=" + NextVirtualKey);
                sb.AppendLine("PrevModifiers=" + PrevModifiers);
                sb.AppendLine("PrevVirtualKey=" + PrevVirtualKey);
                sb.AppendLine("PlayPauseModifiers=" + PlayPauseModifiers);
                sb.AppendLine("PlayPauseVirtualKey=" + PlayPauseVirtualKey);
                sb.AppendLine("SoundEnabled=" + (SoundEnabled ? "true" : "false"));
                sb.AppendLine("OverlayEnabled=" + (OverlayEnabled ? "true" : "false"));
                sb.AppendLine("Port=" + Port);
                File.WriteAllText(_path, sb.ToString(), Encoding.UTF8);
            }
            catch { }
        }

        public string FormatHotkey()
        {
            return FormatCombo(Modifiers, VirtualKey);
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
    }

    internal sealed class HotkeyWindow : NativeWindow, IDisposable
    {
        public const int ID_QUICK_ADD = 9001;
        public const int ID_NEXT_TRACK = 9002;
        public const int ID_PREV_TRACK = 9003;
        public const int ID_PLAY_PAUSE = 9004;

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
                                    var thumb = new Bitmap(52, 52);
                                    using (var g = Graphics.FromImage(thumb))
                                    {
                                        g.InterpolationMode = InterpolationMode.HighQualityBicubic;
                                        g.SmoothingMode = SmoothingMode.AntiAlias;
                                        g.DrawImage(raw, 0, 0, 52, 52);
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

    // Не перехватывающий фокус и прозрачный для кликов мыши OSD-тост поверх безрамочных игр (Dota 2)
    internal sealed class OsdToastForm : Form
    {
        private readonly System.Windows.Forms.Timer _timer;
        private int _ticks;
        private string _header = "";
        private string _subtext = "";
        private Color _accentColor = Color.FromArgb(30, 215, 96);
        private Image _coverImage = null;
        private string _coverUrl = "";

        public OsdToastForm()
        {
            FormBorderStyle = FormBorderStyle.None;
            ShowInTaskbar = false;
            StartPosition = FormStartPosition.Manual;
            DoubleBuffered = true;
            Width = 404;
            Height = 76;
            BackColor = Color.FromArgb(20, 22, 24);
            Opacity = 0.94;

            _timer = new System.Windows.Forms.Timer();
            _timer.Interval = 40;
            _timer.Tick += OnTimerTick;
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
                cp.ExStyle |= NativeMethods.WS_EX_TOPMOST
                            | NativeMethods.WS_EX_TOOLWINDOW
                            | NativeMethods.WS_EX_NOACTIVATE
                            | NativeMethods.WS_EX_TRANSPARENT;
                return cp;
            }
        }

        public void ShowToast(string header, string subtext, Color accent, Image coverImage = null, string coverUrl = "")
        {
            _header = header ?? "";
            _subtext = subtext ?? "";
            _accentColor = accent;
            _coverImage = coverImage;
            _coverUrl = coverUrl ?? "";
            _ticks = 0;
            Opacity = 0.94;

            Rectangle workArea = Screen.PrimaryScreen.WorkingArea;
            int x = workArea.Right - Width - 22;
            int y = workArea.Top + 22;

            if (!Visible)
            {
                Show();
            }

            NativeMethods.SetWindowPos(
                Handle,
                NativeMethods.HWND_TOPMOST,
                x,
                y,
                Width,
                Height,
                NativeMethods.SWP_NOACTIVATE | NativeMethods.SWP_SHOWWINDOW
            );

            Invalidate();
            _timer.Stop();
            _timer.Start();
        }

        public void UpdateCoverIfMatching(string url, Image coverImage)
        {
            if (Visible && !string.IsNullOrEmpty(url) && string.Equals(_coverUrl, url, StringComparison.Ordinal) && coverImage != null)
            {
                _coverImage = coverImage;
                Invalidate();
            }
        }

        private void OnTimerTick(object sender, EventArgs e)
        {
            _ticks++;
            // Держим 1.8 сек (45 тиков по 40мс), затем плавно гасим за 12 тиков
            if (_ticks > 45)
            {
                double nextOpacity = Opacity - 0.08;
                if (nextOpacity <= 0.05)
                {
                    _timer.Stop();
                    Hide();
                    return;
                }
                Opacity = nextOpacity;
            }
        }

        protected override void OnPaint(PaintEventArgs e)
        {
            Graphics g = e.Graphics;
            g.SmoothingMode = SmoothingMode.AntiAlias;
            g.TextRenderingHint = System.Drawing.Text.TextRenderingHint.ClearTypeGridFit;

            Rectangle rect = new Rectangle(0, 0, Width - 1, Height - 1);
            using (var bgBrush = new SolidBrush(Color.FromArgb(20, 22, 26)))
            {
                g.FillRectangle(bgBrush, 0, 0, Width, Height);
            }

            using (var accentBrush = new SolidBrush(_accentColor))
            {
                g.FillRectangle(accentBrush, 0, 0, 5, Height);
            }

            using (var borderPen = new Pen(Color.FromArgb(55, 255, 255, 255), 1f))
            {
                g.DrawRectangle(borderPen, rect);
            }

            int textX = 16;
            if (_coverImage != null)
            {
                int artX = 14;
                int artY = (Height - 52) / 2;
                try
                {
                    g.DrawImage(_coverImage, artX, artY, 52, 52);
                    using (var artBorder = new Pen(Color.FromArgb(65, 255, 255, 255), 1f))
                    {
                        g.DrawRectangle(artBorder, artX, artY, 51, 51);
                    }
                    textX = artX + 52 + 12;
                }
                catch { }
            }

            int textWidth = Math.Max(40, Width - textX - 12);
            var flags = TextFormatFlags.Left | TextFormatFlags.EndEllipsis | TextFormatFlags.NoPrefix | TextFormatFlags.SingleLine;

            using (var titleFont = new Font("Segoe UI Semibold", 10.2f, FontStyle.Bold))
            using (var subFont = new Font("Segoe UI", 9.2f, FontStyle.Regular))
            {
                if (!string.IsNullOrEmpty(_subtext))
                {
                    TextRenderer.DrawText(
                        g,
                        _header,
                        titleFont,
                        new Rectangle(textX, 15, textWidth, 22),
                        _accentColor,
                        flags
                    );
                    TextRenderer.DrawText(
                        g,
                        _subtext,
                        subFont,
                        new Rectangle(textX, 39, textWidth, 22),
                        Color.FromArgb(235, 238, 242),
                        flags
                    );
                }
                else
                {
                    TextRenderer.DrawText(
                        g,
                        _header,
                        titleFont,
                        new Rectangle(textX, 26, textWidth, 24),
                        Color.FromArgb(240, 240, 240),
                        flags
                    );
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
            _listener = new TcpListener(IPAddress.Loopback, _port);
            _listener.Start();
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
                { "action", action }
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
                    ThreadPool.QueueUserWorkItem(_ => HandleClient(client));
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
        private readonly OsdToastForm _toastForm;
        private readonly NotifyIcon _trayIcon;

        private readonly Icon _onlineIcon;
        private readonly Icon _offlineIcon;

        private readonly ToolStripMenuItem _statusMenuItem;
        private readonly ToolStripMenuItem _playlistMenuItem;
        private readonly ToolStripMenuItem _addNowMenuItem;
        private readonly ToolStripMenuItem _pickPlaylistMenuItem;
        private readonly ToolStripMenuItem _hotkeyAddMenuItem;
        private readonly ToolStripMenuItem _hotkeyNextMenuItem;
        private readonly ToolStripMenuItem _hotkeyPrevMenuItem;
        private readonly ToolStripMenuItem _hotkeyPlayPauseMenuItem;
        private readonly ToolStripMenuItem _soundMenuItem;
        private readonly ToolStripMenuItem _overlayMenuItem;
        private readonly ToolStripMenuItem _autorunMenuItem;
        private readonly ToolStripMenuItem _repairSpicetifyMenuItem;
        private readonly System.Windows.Forms.Timer _spicetifyWatchdogTimer;
        private bool _isRepairingSpicetify = false;
        private bool _notifiedSpicetifyReset = false;

        private readonly string _exeDir;
        private string _targetPlaylistName = "";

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

            _toastForm = new OsdToastForm();

            var menu = new ContextMenuStrip();

            _statusMenuItem = new ToolStripMenuItem("⚪ Ожидание подключения Spotify...") { Enabled = false };
            _playlistMenuItem = new ToolStripMenuItem("Плейлист: не выбран") { Enabled = false };

            _addNowMenuItem = new ToolStripMenuItem("⚡ Добавить текущий трек сейчас", null, (_, __) => TriggerSpotifyAction("quick_add"));
            _addNowMenuItem.Font = new Font(menu.Font, FontStyle.Bold);

            var nextNowMenuItem = new ToolStripMenuItem("⏭ Следующий трек", null, (_, __) => TriggerSpotifyAction("next_track"));
            var prevNowMenuItem = new ToolStripMenuItem("⏮ Предыдущий трек", null, (_, __) => TriggerSpotifyAction("prev_track"));
            var playPauseNowMenuItem = new ToolStripMenuItem("⏯ Пауза / Воспроизведение", null, (_, __) => TriggerSpotifyAction("toggle_play"));

            _pickPlaylistMenuItem = new ToolStripMenuItem("🎵 Выбрать целевой плейлист в Spotify...", null, (_, __) =>
            {
                if (!_server.SendCommand("open_settings"))
                {
                    ShowFeedback("Spotify не подключён", "Открой Spotify с установленным расширением Quick Add", Color.FromArgb(233, 20, 41), false);
                }
            });

            var hotkeysRootMenu = new ToolStripMenuItem("⌨ Горячие клавиши (в игре)");
            _hotkeyAddMenuItem = new ToolStripMenuItem("", null, (_, __) => OpenHotkeyDialog(HotkeyWindow.ID_QUICK_ADD));
            _hotkeyNextMenuItem = new ToolStripMenuItem("", null, (_, __) => OpenHotkeyDialog(HotkeyWindow.ID_NEXT_TRACK));
            _hotkeyPrevMenuItem = new ToolStripMenuItem("", null, (_, __) => OpenHotkeyDialog(HotkeyWindow.ID_PREV_TRACK));
            _hotkeyPlayPauseMenuItem = new ToolStripMenuItem("", null, (_, __) => OpenHotkeyDialog(HotkeyWindow.ID_PLAY_PAUSE));
            hotkeysRootMenu.DropDownItems.Add(_hotkeyAddMenuItem);
            hotkeysRootMenu.DropDownItems.Add(_hotkeyNextMenuItem);
            hotkeysRootMenu.DropDownItems.Add(_hotkeyPrevMenuItem);
            hotkeysRootMenu.DropDownItems.Add(_hotkeyPlayPauseMenuItem);

            _soundMenuItem = new ToolStripMenuItem("🔊 Звуковой сигнал при добавлении", null, (_, __) =>
            {
                _config.SoundEnabled = !_config.SoundEnabled;
                _soundMenuItem.Checked = _config.SoundEnabled;
                _config.Save();
            }) { Checked = _config.SoundEnabled };

            _overlayMenuItem = new ToolStripMenuItem("🖥 Мини-уведомление в углу экрана", null, (_, __) =>
            {
                _config.OverlayEnabled = !_config.OverlayEnabled;
                _overlayMenuItem.Checked = _config.OverlayEnabled;
                _config.Save();
            }) { Checked = _config.OverlayEnabled };

            _autorunMenuItem = new ToolStripMenuItem("🚀 Запускать вместе с Windows", null, (_, __) => ToggleAutorun())
            {
                Checked = IsAutorunEnabled()
            };

            _repairSpicetifyMenuItem = new ToolStripMenuItem("🔄 Проверить / починить Spicetify", null, (_, __) => RepairSpicetifyAsync(true));

            var exitMenuItem = new ToolStripMenuItem("Выход", null, (_, __) => ExitApplication());

            menu.Items.Add(_statusMenuItem);
            menu.Items.Add(_playlistMenuItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(_addNowMenuItem);
            menu.Items.Add(nextNowMenuItem);
            menu.Items.Add(prevNowMenuItem);
            menu.Items.Add(playPauseNowMenuItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(_pickPlaylistMenuItem);
            menu.Items.Add(hotkeysRootMenu);
            menu.Items.Add(_repairSpicetifyMenuItem);
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add(_soundMenuItem);
            menu.Items.Add(_overlayMenuItem);
            menu.Items.Add(_autorunMenuItem);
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

            bool silentStart = Array.Exists(args, a => a.Equals("--silent", StringComparison.OrdinalIgnoreCase));
            if (!silentStart)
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
            bool okAdd = _hotkeyWindow.Register(HotkeyWindow.ID_QUICK_ADD, _config.Modifiers, _config.VirtualKey);
            bool okNext = _hotkeyWindow.Register(HotkeyWindow.ID_NEXT_TRACK, _config.NextModifiers, _config.NextVirtualKey);
            bool okPrev = _hotkeyWindow.Register(HotkeyWindow.ID_PREV_TRACK, _config.PrevModifiers, _config.PrevVirtualKey);
            bool okPlay = _hotkeyWindow.Register(HotkeyWindow.ID_PLAY_PAUSE, _config.PlayPauseModifiers, _config.PlayPauseVirtualKey);

            _hotkeyAddMenuItem.Text = (okAdd ? "⚡ Добавить трек: " : "⚠ Добавить (занят): ") + AppConfig.FormatCombo(_config.Modifiers, _config.VirtualKey);
            _hotkeyNextMenuItem.Text = (okNext ? "⏭ Следующий трек: " : "⚠ След. трек (занят): ") + AppConfig.FormatCombo(_config.NextModifiers, _config.NextVirtualKey);
            _hotkeyPrevMenuItem.Text = (okPrev ? "⏮ Предыдущий трек: " : "⚠ Пред. трек (занят): ") + AppConfig.FormatCombo(_config.PrevModifiers, _config.PrevVirtualKey);
            _hotkeyPlayPauseMenuItem.Text = (okPlay ? "⏯ Пауза / Плей: " : "⚠ Пауза (занят): ") + AppConfig.FormatCombo(_config.PlayPauseModifiers, _config.PlayPauseVirtualKey);

            return okAdd;
        }

        private void OnGlobalHotkeyPressed(int id)
        {
            if (id == HotkeyWindow.ID_QUICK_ADD) TriggerSpotifyAction("quick_add");
            else if (id == HotkeyWindow.ID_NEXT_TRACK) TriggerSpotifyAction("next_track");
            else if (id == HotkeyWindow.ID_PREV_TRACK) TriggerSpotifyAction("prev_track");
            else if (id == HotkeyWindow.ID_PLAY_PAUSE) TriggerSpotifyAction("toggle_play");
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
        }

        private void HandlePluginMessage(Dictionary<string, object> msg)
        {
            string type = GetStr(msg, "type");
            WriteLog("PluginMsg type=" + type + " status=" + GetStr(msg, "status") + " playlist=" + GetStr(msg, "playlist") + " track=" + GetStr(msg, "track") + " msg=" + GetStr(msg, "message") + " cur=" + GetStr(msg, "currentTrack"));
            if (type == "state")
            {
                _targetPlaylistName = GetStr(msg, "playlist");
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
                string track = GetStr(msg, "track");
                string playlist = GetStr(msg, "playlist");
                string message = GetStr(msg, "message");
                string coverUrl = GetStr(msg, "cover");

                if (!string.IsNullOrEmpty(playlist))
                {
                    _targetPlaylistName = playlist;
                    UpdateConnectionUi(true);
                }

                if (status == "playback")
                {
                    string header = GetStr(msg, "header");
                    ShowFeedback(
                        !string.IsNullOrEmpty(header) ? header : "🎵 Плеер",
                        track,
                        Color.FromArgb(56, 189, 248),
                        true,
                        coverUrl
                    );
                }
                else if (status == "added")
                {
                    if (_config.SoundEnabled) ChimePlayer.PlayAdded();
                    ShowFeedback(
                        "✓ Добавлено в «" + playlist + "»",
                        track,
                        Color.FromArgb(30, 215, 96),
                        true,
                        coverUrl
                    );
                }
                else if (status == "duplicate")
                {
                    if (_config.SoundEnabled) ChimePlayer.PlayDuplicate();
                    ShowFeedback(
                        "⚡ Уже есть в «" + playlist + "»",
                        track,
                        Color.FromArgb(255, 164, 43),
                        true,
                        coverUrl
                    );
                }
                else
                {
                    if (_config.SoundEnabled) ChimePlayer.PlayError();
                    ShowFeedback(
                        "⚠ Quick Add",
                        !string.IsNullOrEmpty(message) ? message : "Не удалось добавить трек",
                        Color.FromArgb(233, 20, 41),
                        true,
                        ""
                    );
                }
            }
        }

        private void ShowFeedback(string header, string subtext, Color accent, bool respectOverlaySetting, string coverUrl = "")
        {
            if (respectOverlaySetting && !_config.OverlayEnabled)
                return;

            Bitmap cached = CoverArtCache.TryGetCached(coverUrl);
            _toastForm.ShowToast(header, subtext, accent, cached, coverUrl);

            if (cached == null && CoverArtCache.IsAllowedCoverUrl(coverUrl))
            {
                CoverArtCache.FetchAsync(coverUrl, (loadedUrl, bmp) =>
                {
                    _uiContext.Post(_ => _toastForm.UpdateCoverIfMatching(loadedUrl, bmp), null);
                });
            }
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
            string title = "Добавить трек";
            uint curMod = _config.Modifiers;
            uint curVk = _config.VirtualKey;

            if (slotId == HotkeyWindow.ID_NEXT_TRACK)
            {
                title = "Следующий трек";
                curMod = _config.NextModifiers;
                curVk = _config.NextVirtualKey;
            }
            else if (slotId == HotkeyWindow.ID_PREV_TRACK)
            {
                title = "Предыдущий трек";
                curMod = _config.PrevModifiers;
                curVk = _config.PrevVirtualKey;
            }
            else if (slotId == HotkeyWindow.ID_PLAY_PAUSE)
            {
                title = "Пауза / Плей";
                curMod = _config.PlayPauseModifiers;
                curVk = _config.PlayPauseVirtualKey;
            }

            _hotkeyWindow.Unregister(slotId);

            using (var dlg = new HotkeyCaptureForm(title, curMod, curVk))
            {
                if (dlg.ShowDialog() == DialogResult.OK)
                {
                    uint newMod = dlg.CapturedModifiers;
                    uint newVk = dlg.CapturedVirtualKey;

                    if (_hotkeyWindow.Register(slotId, newMod, newVk))
                    {
                        if (slotId == HotkeyWindow.ID_QUICK_ADD)
                        {
                            _config.Modifiers = newMod;
                            _config.VirtualKey = newVk;
                        }
                        else if (slotId == HotkeyWindow.ID_NEXT_TRACK)
                        {
                            _config.NextModifiers = newMod;
                            _config.NextVirtualKey = newVk;
                        }
                        else if (slotId == HotkeyWindow.ID_PREV_TRACK)
                        {
                            _config.PrevModifiers = newMod;
                            _config.PrevVirtualKey = newVk;
                        }
                        else if (slotId == HotkeyWindow.ID_PLAY_PAUSE)
                        {
                            _config.PlayPauseModifiers = newMod;
                            _config.PlayPauseVirtualKey = newVk;
                        }

                        _config.Save();
                        RegisterAllHotkeys();
                        UpdateConnectionUi(_server.IsSpotifyConnected);
                        ShowFeedback(
                            "⌨ " + title + ": " + AppConfig.FormatCombo(newMod, newVk),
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
            _trayIcon.Visible = false;
            _hotkeyWindow.Dispose();
            _server.Dispose();
            _toastForm.Close();
            _onlineIcon.Dispose();
            _offlineIcon.Dispose();
            _trayIcon.Dispose();
            Application.Exit();
        }
    }
}
