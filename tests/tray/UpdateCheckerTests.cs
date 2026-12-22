// Проверка обновлятора трей-агента. Собирается вместе с SpotifyQuickAddTray.cs:
//   powershell -File tests\tray\run-update-tests.ps1           (офлайн-проверки)
//   powershell -File tests\tray\run-update-tests.ps1 -Online   (+ настоящий релиз с GitHub)
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.IO.Compression;
using System.Net;
using System.Net.Sockets;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Threading;
using System.Windows.Forms;

namespace SpotifyQuickAdd
{
    internal static class UpdateCheckerTests
    {
        private static int _failed;

        private static void Check(bool ok, string name)
        {
            Console.WriteLine((ok ? "  ok   " : "  FAIL ") + name);
            if (!ok) _failed++;
        }

        private static string Release(string tag, string assetName, string url, string digest, string extra)
        {
            return "{\"tag_name\":\"" + tag + "\",\"draft\":false,\"prerelease\":false," +
                   "\"html_url\":\"https://github.com/nypzlst/spotifeatures/releases/tag/" + tag + "\"," + extra +
                   "\"assets\":[{\"name\":\"" + assetName + "\",\"size\":272346," +
                   "\"browser_download_url\":\"" + url + "\",\"digest\":\"" + digest + "\"}]}";
        }

        [STAThread]
        private static int Main(string[] args)
        {
            bool online = Array.IndexOf(args, "--online") >= 0;
            string sha = "93631661f25fdde800d765f10a9d98e711df40565cf479fe195679bab1e867c6";
            string url = "https://github.com/nypzlst/spotifeatures/releases/download/v1.6.0/SpotiFeatures-v1.6.0.zip";

            Console.WriteLine("Версии:");
            Check(UpdateChecker.CompareVersions("1.6.0", "1.5.1") > 0, "1.6.0 новее 1.5.1");
            Check(UpdateChecker.CompareVersions("v1.10.0", "1.9.9") > 0, "1.10.0 новее 1.9.9 (числа, не строки)");
            Check(UpdateChecker.CompareVersions("1.5.1", "v1.5.1") == 0, "v-префикс не мешает");
            Check(UpdateChecker.CompareVersions("1.5.0", "1.5.1") < 0, "1.5.0 старее 1.5.1");
            Check(UpdateChecker.CompareVersions("garbage", "1.0.0") < 0, "мусор не считается новой версией");
            Check(UpdateChecker.ParseVersion("1.5") == null && UpdateChecker.ParseVersion("1.5.1-beta") == null && UpdateChecker.ParseVersion("-1.5.1") == null, "не X.Y.Z отклоняется");
            Check(UpdateChecker.ParseVersion(UpdateChecker.BuiltVersion) != null, "BuiltVersion = X.Y.Z");

            Console.WriteLine("Разбор релиза:");
            ReleaseInfo r = UpdateChecker.ParseRelease(Release("v1.6.0", "SpotiFeatures-v1.6.0.zip", url, "sha256:" + sha.ToUpperInvariant(), ""));
            Check(r != null && r.Version == "1.6.0" && r.AssetUrl == url && r.Sha256 == sha && r.Size == 272346, "нормальный релиз разобран, хэш в нижнем регистре");
            Check(r != null && r.PageUrl.EndsWith("/releases/tag/v1.6.0"), "ссылка на страницу релиза");
            Check(UpdateChecker.ParseRelease(Release("v1.6.0", "SpotiFeatures-v1.6.0.zip", url, "", "")) == null, "без digest — не ставим");
            Check(UpdateChecker.ParseRelease(Release("v1.6.0", "SpotiFeatures-v1.6.0.zip", url, "sha256:1234", "")) == null, "кривой digest — не ставим");
            Check(UpdateChecker.ParseRelease(Release("v1.6.0", "SpotiFeatures-v1.6.0.zip", url, "md5:" + sha, "")) == null, "не sha256 — не ставим");
            Check(UpdateChecker.ParseRelease(Release("v1.6.0", "SpotiFeatures-v1.6.0.zip",
                "https://evil.example.com/SpotiFeatures-v1.6.0.zip", "sha256:" + sha, "")) == null, "архив с чужого сайта — не ставим");
            Check(UpdateChecker.ParseRelease(Release("v1.6.0", "SpotiFeatures-v1.6.0.zip",
                "https://github.com/someone/else/releases/download/v1.6.0/SpotiFeatures-v1.6.0.zip", "sha256:" + sha, "")) == null, "архив из чужого репозитория — не ставим");
            Check(UpdateChecker.ParseRelease(Release("v1.6.0", "SpotiFeatures-v1.6.0.zip",
                "https://github.com/nypzlst/spotifeatures/releases/download/v1.5.1/SpotiFeatures-v1.6.0.zip", "sha256:" + sha, "")) == null, "архив из другого тега — не ставим");
            Check(UpdateChecker.ParseRelease(Release("v1.6.0", "Other.zip", url, "sha256:" + sha, "")) == null, "нет SpotiFeatures-vX.zip — не ставим");
            Check(UpdateChecker.ParseRelease(Release("v1.6.0-rc1", "SpotiFeatures-v1.6.0-rc1.zip", url, "sha256:" + sha, "")) == null, "тег не X.Y.Z — не ставим");
            Check(UpdateChecker.ParseRelease(Release("v1.6.0", "SpotiFeatures-v1.6.0.zip", url, "sha256:" + sha, "").Replace("\"prerelease\":false", "\"prerelease\":true")) == null, "пре-релиз — не ставим");
            Check(UpdateChecker.ParseRelease(Release("v1.6.0", "SpotiFeatures-v1.6.0.zip", url, "sha256:" + sha, "").Replace("\"draft\":false", "\"draft\":true")) == null, "черновик — не ставим");
            Check(UpdateChecker.ParseRelease(Release("v1.6.0", "SpotiFeatures-v1.6.0.zip", url, "sha256:" + sha, "").Replace("272346", "999999999")) == null, "огромный архив — не ставим");
            Check(UpdateChecker.ParseRelease(Release("v1.6.0", "SpotiFeatures-v1.6.0.zip", url, "sha256:" + sha, "")
                .Replace("https://github.com/nypzlst/spotifeatures/releases/tag/v1.6.0", "https://evil.example.com/")).PageUrl
                == "https://github.com/nypzlst/spotifeatures/releases", "чужая страница релиза заменяется на нашу");
            Check(UpdateChecker.ParseRelease("not json") == null && UpdateChecker.ParseRelease("") == null && UpdateChecker.ParseRelease("[]") == null, "мусор вместо JSON");

            Console.WriteLine("Запуск установщика:");
            CheckInstallerLaunch();

            Console.WriteLine("F7 — ответ сразу:");
            HudTests();

            Console.WriteLine("Мост (зависшие соединения):");
            CheckBridgeTimeouts();

            if (online)
            {
                Console.WriteLine("Настоящий релиз на GitHub:");
                ServicePointManagerTls();
                ReleaseInfo live = null;
                try { live = UpdateChecker.FetchLatest(); } catch (Exception ex) { Console.WriteLine("    " + ex.Message); }
                Check(live != null, "releases/latest разобран");
                if (live != null)
                {
                    Console.WriteLine("    последняя версия " + live.Version + ", " + live.AssetName + ", sha256 " + live.Sha256.Substring(0, 12) + "…");
                    string dir = Path.Combine(Path.GetTempPath(), "sf-update-test-" + Guid.NewGuid().ToString("N"));
                    Directory.CreateDirectory(dir);
                    try
                    {
                        string zip = Path.Combine(dir, live.AssetName);
                        bool ok = true;
                        try { UpdateChecker.DownloadVerified(live, zip); } catch (Exception ex) { ok = false; Console.WriteLine("    " + ex.Message); }
                        Check(ok && File.Exists(zip) && new FileInfo(zip).Length == live.Size, "архив скачан, контрольная сумма совпала");

                        var forged = new ReleaseInfo();
                        forged.AssetUrl = live.AssetUrl;
                        forged.AssetName = live.AssetName;
                        forged.Sha256 = new string('0', 64);
                        string zip2 = Path.Combine(dir, "forged.zip");
                        bool rejected = false;
                        try { UpdateChecker.DownloadVerified(forged, zip2); } catch (InvalidOperationException) { rejected = true; }
                        Check(rejected && !File.Exists(zip2), "неверная сумма — архив отклонён и удалён");
                    }
                    finally
                    {
                        try { Directory.Delete(dir, true); } catch { }
                    }
                }
            }

            Console.WriteLine(_failed == 0 ? "Все проверки пройдены" : _failed + " проверок не прошли");
            return _failed == 0 ? 0 : 1;
        }

        // Регрессия: установщик, запущенный агентом, не должен держать порт моста после остановки агента
        // (иначе новый агент падает с «Обычно разрешается только одно использование адреса сокета»),
        // а вопрос Read-Host в скрытом окне должен давать ошибку, а не вечное ожидание.
        private static void CheckInstallerLaunch()
        {
            string work = Path.Combine(Path.GetTempPath(), "sf-installer-test-" + Guid.NewGuid().ToString("N"));
            Directory.CreateDirectory(work);
            Process p = null;
            try
            {
                string zip = Path.Combine(work, "pkg.zip");
                using (ZipArchive z = ZipFile.Open(zip, ZipArchiveMode.Create))
                using (var w = new StreamWriter(z.CreateEntry("pkg/install.ps1").Open()))
                {
                    w.Write("param([switch]$Silent,[string]$LogPath='')\r\n$ErrorActionPreference='Stop'\r\nStart-Sleep 3\r\n$a = Read-Host 'question'\r\nStart-Sleep 60\r\n");
                }

                int port = 29790 + new Random().Next(9);
                var srv = new LocalBridgeServer(port);
                srv.Start();
                p = UpdateChecker.StartInstall(zip, work, Path.Combine(work, "install.log"));
                Thread.Sleep(1500);
                srv.Dispose();
                Thread.Sleep(300);
                bool rebound = false;
                try { var l = new TcpListener(IPAddress.Loopback, port); l.Start(); l.Stop(); rebound = true; }
                catch (Exception ex) { Console.WriteLine("    " + ex.Message); }
                Check(rebound && !p.HasExited, "порт моста свободен, пока установщик ещё работает");

                bool exited = p.WaitForExit(40000);
                Check(exited && p.ExitCode != 0, "вопрос в скрытом установщике — ошибка, а не зависание");
            }
            finally
            {
                if (p != null && !p.HasExited) { try { p.Kill(); } catch { } }
                Thread.Sleep(300);
                try { Directory.Delete(work, true); } catch { }
            }
        }

        private static string Ping(int port, string origin)
        {
            using (var c = new TcpClient())
            {
                c.ReceiveTimeout = 5000;
                c.Connect(IPAddress.Loopback, port);
                NetworkStream s = c.GetStream();
                byte[] req = System.Text.Encoding.ASCII.GetBytes("GET /ping HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: " + origin + "\r\n\r\n");
                s.Write(req, 0, req.Length);
                var buf = new byte[512];
                int n = s.Read(buf, 0, buf.Length);
                string resp = System.Text.Encoding.ASCII.GetString(buf, 0, n);
                return resp.Substring(0, resp.IndexOf("\r\n", StringComparison.Ordinal));
            }
        }

        // Локальная программа не должна подвесить мост «молчащими» соединениями:
        // их закрывают через IoTimeoutMs, сверх MaxClients — сразу; WebSocket Spotify при этом живёт.
        private static void CheckBridgeTimeouts()
        {
            int port = 29780 + new Random().Next(9);
            var srv = new LocalBridgeServer(port);
            srv.Start();
            var idle = new List<TcpClient>();
            TcpClient ws = null;
            try
            {
                Check(Ping(port, "https://xpui.app.spotify.com").Contains("200"), "/ping от Spotify — 200");
                Check(Ping(port, "https://evil.example.com").Contains("403"), "/ping с чужого сайта — 403");

                ws = new TcpClient();
                ws.Connect(IPAddress.Loopback, port);
                NetworkStream wss = ws.GetStream();
                byte[] up = System.Text.Encoding.ASCII.GetBytes("GET /ws HTTP/1.1\r\nHost: 127.0.0.1\r\nOrigin: https://xpui.app.spotify.com\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==\r\nSec-WebSocket-Version: 13\r\n\r\n");
                wss.Write(up, 0, up.Length);
                ws.ReceiveTimeout = 5000;
                var hb = new byte[256];
                int hn = wss.Read(hb, 0, hb.Length);
                Check(System.Text.Encoding.ASCII.GetString(hb, 0, hn).Contains("101"), "WebSocket от Spotify открыт");

                for (int i = 0; i < LocalBridgeServer.MaxClients + 8; i++)
                {
                    var c = new TcpClient();
                    c.Connect(IPAddress.Loopback, port);
                    idle.Add(c);
                }
                Thread.Sleep(500);
                int closedEarly = 0;
                foreach (TcpClient c in idle)
                {
                    try
                    {
                        c.Client.Blocking = false;
                        var one = new byte[1];
                        if (c.Client.Poll(0, SelectMode.SelectRead) && c.Client.Receive(one) == 0) closedEarly++;
                    }
                    catch (SocketException) { closedEarly++; }
                    finally { c.Client.Blocking = true; }
                }
                Check(closedEarly >= 8, "соединения сверх лимита закрыты сразу (" + closedEarly + ")");

                Thread.Sleep(LocalBridgeServer.IoTimeoutMs + 1500);
                bool freed = false;
                try { freed = Ping(port, "https://xpui.app.spotify.com").Contains("200"); } catch { }
                Check(freed, "через " + (LocalBridgeServer.IoTimeoutMs / 1000) + " с молчащие соединения закрыты, мост снова отвечает");

                bool wsAlive = ws.Connected && !(ws.Client.Poll(0, SelectMode.SelectRead) && ws.Client.Available == 0);
                Check(wsAlive, "молчащий WebSocket Spotify не закрыт таймаутом");
            }
            finally
            {
                foreach (TcpClient c in idle) { try { c.Close(); } catch { } }
                if (ws != null) { try { ws.Close(); } catch { } }
                srv.Dispose();
            }
        }

        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateDesktop(string name, IntPtr device, IntPtr devmode, int flags, uint access, IntPtr attributes);
        [DllImport("user32.dll", SetLastError = true)]
        private static extern bool SetThreadDesktop(IntPtr desktop);

        private static void HudTests()
        {
            var state = new Dictionary<string, object> {
                { "title", "Empathy" }, { "artist", "Crystal Castles" }, { "album", "(II)" },
                { "currentTrack", "Crystal Castles — Empathy" }, { "cover", "https://i.scdn.co/image/x" } };
            HudData d = TrayAppContext.BuildAddingHud(state, "Солянка");
            Check(d.Header == "Добавляю в «Солянка»…" && d.Title == "Empathy" && d.Artist == "Crystal Castles" && d.CoverUrl.EndsWith("/x"), "на карточке — трек и плейлист");
            state.Remove("title"); state.Remove("artist");
            d = TrayAppContext.BuildAddingHud(state, "");
            Check(d.Header == "Добавляю…" && d.Title == "Crystal Castles — Empathy", "расширение старой версии: хватает и строки «Артист — Трек»");
            d = TrayAppContext.BuildAddingHud(null, null);
            Check(d.Title == "Текущий трек", "ещё не знаем, что играет");

            var msg = new Dictionary<string, object> { { "waitMs", 12 }, { "checkMs", 3 }, { "addMs", 340.4m } };
            Check(TrayAppContext.FormatTimings(msg) == " waitMs=12 checkMs=3 addMs=340", "время шагов в журнале:" + TrayAppContext.FormatTimings(msg));
            Check(TrayAppContext.FormatTimings(new Dictionary<string, object> { { "waitMs", -1 } }) == "", "нет замеров — строка журнала прежняя");

            // «Добавлено» приходит, пока «Добавляю…» ещё проявляется. Окно — на отдельном невидимом рабочем столе.
            double alpha = -1, held = -1;
            string error = "";
            var th = new Thread(() =>
            {
                IntPtr desk = CreateDesktop("sfHudTest" + Process.GetCurrentProcess().Id, IntPtr.Zero, IntPtr.Zero, 0, 0x10000000, IntPtr.Zero);
                if (desk == IntPtr.Zero || !SetThreadDesktop(desk)) { error = "нет отдельного рабочего стола"; return; }
                try
                {
                    using (var hud = new NowPlayingHudForm())
                    {
                        FieldInfo f = typeof(NowPlayingHudForm).GetField("_alpha", BindingFlags.NonPublic | BindingFlags.Instance);
                        hud.ShowHud(new HudData(), 8000);
                        // Ровно середина появления: первый показ окна сам занимает разное время
                        f.SetValue(hud, 0.4);
                        typeof(NowPlayingHudForm).GetField("_phase", BindingFlags.NonPublic | BindingFlags.Instance).SetValue(hud, 1);
                        typeof(NowPlayingHudForm).GetField("_phaseStart", BindingFlags.NonPublic | BindingFlags.Instance).SetValue(hud, DateTime.UtcNow.AddMilliseconds(-72));
                        hud.ShowHud(new HudData(), 900);
                        Pump(500);
                        alpha = (double)f.GetValue(hud);
                        Pump(2500);
                        held = (double)f.GetValue(hud);
                    }
                }
                catch (Exception ex) { error = ex.Message; }
            });
            th.SetApartmentState(ApartmentState.STA);
            th.Start();
            th.Join(15000);
            Check(error == "" && alpha == 1.0, "карточка не застывает полупрозрачной (" + (error == "" ? alpha.ToString("0.00") : error) + ")");
            Check(error == "" && held == 0.0, "и уходит с экрана вовремя");
        }

        private static void Pump(int ms)
        {
            DateTime until = DateTime.UtcNow.AddMilliseconds(ms);
            while (DateTime.UtcNow < until) { Application.DoEvents(); Thread.Sleep(5); }
        }

        private static void ServicePointManagerTls()
        {
            try { System.Net.ServicePointManager.SecurityProtocol = (System.Net.SecurityProtocolType)3072 | (System.Net.SecurityProtocolType)12288; }
            catch { System.Net.ServicePointManager.SecurityProtocol = (System.Net.SecurityProtocolType)3072; }
        }
    }
}
