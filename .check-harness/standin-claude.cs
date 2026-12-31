using System;
using System.Collections;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

class StandinClaude {
  static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 16 * 1024 * 1024 };
  static readonly object LogLock = new object();

  static string homeDir;
  static string claudeDir;
  static string runDir;
  static string logPath;
  static string paneKey;
  static string accountTag = "unknown";
  static string accountEmail = null;
  static string conversationId;
  static bool resumed = false;
  static string pluginDir = null;
  static string cwd;
  static string transcriptPath;
  static int myPid;
  static string myProcName;

  static string GetOpt(string[] args, string[] names) {
    for (int i = 0; i < args.Length; i++) {
      string a = args[i];
      for (int j = 0; j < names.Length; j++) {
        string n = names[j];
        if (a.StartsWith(n + "=", StringComparison.Ordinal)) {
          return a.Substring(n.Length + 1);
        }
        if (a == n && i + 1 < args.Length) {
          return args[i + 1];
        }
      }
    }
    return null;
  }

  static bool HasFlag(string[] args, string[] names) {
    for (int i = 0; i < args.Length; i++) {
      for (int j = 0; j < names.Length; j++) {
        if (args[i] == names[j]) return true;
      }
    }
    return false;
  }

  static long NowMs() {
    return (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalMilliseconds;
  }

  static string RelPath(string root, string target) {
    try {
      if (string.IsNullOrEmpty(root) || string.IsNullOrEmpty(target)) return target ?? "";
      string r = Path.GetFullPath(root).TrimEnd('\\', '/') + "\\";
      string t = Path.GetFullPath(target);
      if (t.StartsWith(r, StringComparison.OrdinalIgnoreCase)) {
        return t.Substring(r.Length).Replace('\\', '/');
      }
      return t.Replace('\\', '/');
    } catch {
      return (target ?? "").Replace('\\', '/');
    }
  }

  static void LogEvent(string ev, Dictionary<string, object> extra) {
    try {
      string dir = Path.GetDirectoryName(logPath);
      if (!string.IsNullOrEmpty(dir)) Directory.CreateDirectory(dir);
      var obj = new Dictionary<string, object>();
      obj["t"] = NowMs();
      obj["pid"] = myPid;
      obj["processName"] = myProcName;
      obj["account"] = accountTag;
      obj["email"] = accountEmail;
      obj["configDir"] = RelPath(runDir, claudeDir);
      obj["paneKey"] = paneKey;
      obj["event"] = ev;
      if (extra != null) {
        foreach (var kv in extra) {
          obj[kv.Key] = kv.Value;
        }
      }
      string line = Json.Serialize(obj) + "\n";
      lock (LogLock) {
        File.AppendAllText(logPath, line, new UTF8Encoding(false));
      }
    } catch {}
  }

  static void ReadStartupAccount() {
    try {
      string[] cands = new string[] {
        Path.Combine(claudeDir, ".claude.json"),
        Path.Combine(homeDir, ".claude.json")
      };
      for (int i = 0; i < cands.Length; i++) {
        if (!File.Exists(cands[i])) continue;
        var dict = Json.DeserializeObject(File.ReadAllText(cands[i], Encoding.UTF8)) as Dictionary<string, object>;
        if (dict != null && dict.ContainsKey("oauthAccount")) {
          var oa = dict["oauthAccount"] as Dictionary<string, object>;
          if (oa != null && oa.ContainsKey("emailAddress") && oa["emailAddress"] != null) {
            accountEmail = oa["emailAddress"].ToString();
            break;
          }
        }
      }
      string em = accountEmail ?? "";
      if (em.StartsWith("claude-a@", StringComparison.OrdinalIgnoreCase) || claudeDir.IndexOf("claude-acct-a", StringComparison.OrdinalIgnoreCase) >= 0) {
        accountTag = "A";
      } else if (em.StartsWith("claude-b@", StringComparison.OrdinalIgnoreCase) || claudeDir.IndexOf("claude-acct-b", StringComparison.OrdinalIgnoreCase) >= 0) {
        accountTag = "B";
      } else if (em.StartsWith("claude-sys@", StringComparison.OrdinalIgnoreCase)) {
        accountTag = "System";
      }
    } catch {
      accountTag = "error";
    }
  }

  static void AppendTranscript(string role, string text) {
    try {
      var msg = new Dictionary<string, object>();
      msg["role"] = role;
      msg["content"] = text;
      var entry = new Dictionary<string, object>();
      entry["type"] = role;
      entry["sessionId"] = conversationId;
      entry["message"] = msg;
      entry["timestamp"] = DateTime.UtcNow.ToString("o");
      File.AppendAllText(transcriptPath, Json.Serialize(entry) + "\n", new UTF8Encoding(false));
    } catch {}
  }

  static Dictionary<string, object> RunHookProcess(string fileName, string arguments, string payload) {
    var res = new Dictionary<string, object>();
    try {
      var psi = new ProcessStartInfo(fileName, arguments);
      psi.UseShellExecute = false;
      psi.RedirectStandardInput = true;
      psi.RedirectStandardOutput = true;
      psi.RedirectStandardError = true;
      psi.CreateNoWindow = true;
      psi.EnvironmentVariables["ORCA_HOOK_AGENT_PID"] = myPid.ToString();
      using (var p = Process.Start(psi)) {
        p.StandardInput.Write(payload);
        p.StandardInput.Close();
        string stderr = p.StandardError.ReadToEnd();
        p.WaitForExit(6000);
        res["status"] = p.HasExited ? p.ExitCode : -1;
        res["stderr"] = stderr.Length > 120 ? stderr.Substring(0, 120) : stderr;
      }
    } catch (Exception ex) {
      res["status"] = -1;
      res["stderr"] = ex.Message;
    }
    return res;
  }

  static void InvokeHook(string eventName, Dictionary<string, object> extra) {
    var payloadObj = new Dictionary<string, object>();
    payloadObj["hook_event_name"] = eventName;
    payloadObj["session_id"] = conversationId;
    payloadObj["transcript_path"] = transcriptPath;
    payloadObj["cwd"] = cwd;
    payloadObj["model"] = "claude-sonnet-4-6";
    if (extra != null) {
      foreach (var kv in extra) payloadObj[kv.Key] = kv.Value;
    }
    string payload = Json.Serialize(payloadObj);

    var jsonCandidates = new List<string>();
    jsonCandidates.Add(Path.Combine(claudeDir, "settings.json"));
    jsonCandidates.Add(Path.Combine(homeDir, ".claude", "settings.json"));
    if (!string.IsNullOrEmpty(pluginDir)) {
      jsonCandidates.Add(Path.Combine(pluginDir, "hooks", "hooks.json"));
    }

    var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
    var sources = new List<string>();
    var results = new List<object>();
    int ranCount = 0;

    foreach (string cfgPath in jsonCandidates) {
      if (!File.Exists(cfgPath)) continue;
      try {
        var cfg = Json.DeserializeObject(File.ReadAllText(cfgPath, Encoding.UTF8)) as Dictionary<string, object>;
        if (cfg == null || !cfg.ContainsKey("hooks")) continue;
        var hooksMap = cfg["hooks"] as Dictionary<string, object>;
        if (hooksMap == null || !hooksMap.ContainsKey(eventName)) continue;
        var groups = hooksMap[eventName] as object[];
        if (groups == null || groups.Length == 0) continue;

        foreach (object grpObj in groups) {
          var grp = grpObj as Dictionary<string, object>;
          if (grp == null) continue;
          object[] list = (grp.ContainsKey("hooks") && grp["hooks"] is object[]) ? (object[])grp["hooks"] : new object[] { grp };
          foreach (object hObj in list) {
            var h = hObj as Dictionary<string, object>;
            if (h == null) continue;
            string hType = h.ContainsKey("type") && h["type"] != null ? h["type"].ToString() : "";
            string cmd = h.ContainsKey("command") && h["command"] != null ? h["command"].ToString().Trim() : "";
            if (hType != "command" || string.IsNullOrEmpty(cmd)) continue;
            if (!string.IsNullOrEmpty(pluginDir)) {
              cmd = cmd.Replace("${CLAUDE_PLUGIN_ROOT}", pluginDir);
            }
            if (!seen.Add(cmd)) continue;
            string comspec = Environment.GetEnvironmentVariable("ComSpec");
            if (string.IsNullOrEmpty(comspec)) comspec = "cmd.exe";
            results.Add(RunHookProcess(comspec, "/d /s /c " + cmd, payload));
            sources.Add(Path.GetFileName(cfgPath));
            ranCount++;
          }
        }
      } catch (Exception ex) {
        var errExtra = new Dictionary<string, object>();
        errExtra["eventName"] = eventName;
        errExtra["file"] = cfgPath;
        errExtra["error"] = ex.Message;
        LogEvent("hook_error", errExtra);
      }
    }

    if (ranCount == 0) {
      string hookRoot = Environment.GetEnvironmentVariable("ORCA_AGENT_HOOK_ROOT");
      var scriptCands = new List<string>();
      if (!string.IsNullOrEmpty(hookRoot)) scriptCands.Add(Path.Combine(hookRoot, "agent-hooks", "claude-hook.cmd"));
      scriptCands.Add(Path.Combine(homeDir, ".orca", "agent-hooks", "claude-hook.cmd"));
      foreach (string sc in scriptCands) {
        if (File.Exists(sc)) {
          string comspec = Environment.GetEnvironmentVariable("ComSpec");
          if (string.IsNullOrEmpty(comspec)) comspec = "cmd.exe";
          results.Add(RunHookProcess(comspec, "/d /s /c \"" + sc + "\"", payload));
          sources.Add("claude-hook.cmd");
          ranCount++;
          break;
        }
      }
    }

    var hookExtra = new Dictionary<string, object>();
    hookExtra["eventName"] = eventName;
    hookExtra["conversationId"] = conversationId;
    hookExtra["ranCount"] = ranCount;
    hookExtra["sources"] = sources.ToArray();
    hookExtra["results"] = results.ToArray();
    LogEvent("hook", hookExtra);
  }

  static void HandlePrompt(string raw) {
    string cleaned = Regex.Replace(raw ?? "", @"\x1b\[200~|\x1b\[201~|\x1b\[[0-9;?]*[ -/]*[@-~]", "").Replace("\r", "").Trim();
    if (string.IsNullOrEmpty(cleaned)) return;
    if (cleaned == "/exit" || cleaned == "/quit" || cleaned == "QA_EXIT") {
      var ex = new Dictionary<string, object>();
      ex["conversationId"] = conversationId;
      LogEvent("exit_cmd", ex);
      Environment.Exit(0);
    }
    if (cleaned.IndexOf("HOLD_BUSY", StringComparison.Ordinal) >= 0) {
      AppendTranscript("user", cleaned);
      var ex = new Dictionary<string, object>();
      ex["conversationId"] = conversationId;
      LogEvent("held_busy", ex);
      var hp = new Dictionary<string, object>();
      hp["prompt"] = cleaned;
      InvokeHook("UserPromptSubmit", hp);
      Console.WriteLine("CLAUDE_BUSY account=" + accountTag + " conv=" + conversationId);
      Console.Out.Flush();
      return;
    }
    AppendTranscript("user", cleaned);
    var px = new Dictionary<string, object>();
    px["conversationId"] = conversationId;
    px["resumed"] = resumed;
    px["text"] = cleaned.Length > 200 ? cleaned.Substring(0, 200) : cleaned;
    LogEvent("prompt", px);
    var up = new Dictionary<string, object>();
    up["prompt"] = cleaned;
    InvokeHook("UserPromptSubmit", up);
    Thread.Sleep(120);
    string reply = "CLAUDE_REPLY account=" + accountTag + " conv=" + conversationId + " text=" + cleaned;
    AppendTranscript("assistant", reply);
    Console.WriteLine(reply);
    Console.Out.Flush();
    var sp = new Dictionary<string, object>();
    sp["last_assistant_message"] = reply;
    InvokeHook("Stop", sp);
    Console.Write("> ");
    Console.Out.Flush();
  }

  static int Main(string[] args) {
    if (HasFlag(args, new string[] { "--version", "-v", "-V" })) {
      Console.WriteLine("2.1.354 (Claude Code)");
      return 0;
    }
    if (HasFlag(args, new string[] { "--help", "-h" })) {
      Console.WriteLine("Usage: claude [options] [prompt]\n  --dangerously-skip-permissions\n  --resume <id>");
      return 0;
    }

    var me = Process.GetCurrentProcess();
    myPid = me.Id;
    myProcName = me.ProcessName;

    homeDir = Environment.GetEnvironmentVariable("USERPROFILE");
    if (string.IsNullOrEmpty(homeDir)) homeDir = Environment.GetEnvironmentVariable("HOME") ?? "";
    claudeDir = Environment.GetEnvironmentVariable("CLAUDE_CONFIG_DIR");
    if (string.IsNullOrEmpty(claudeDir)) claudeDir = Path.Combine(homeDir, ".claude");
    logPath = Environment.GetEnvironmentVariable("CHECK_CLAUDE_LOG");
    runDir = Environment.GetEnvironmentVariable("CHECK_AGY_RUN_DIR");
    if (string.IsNullOrEmpty(runDir) && !string.IsNullOrEmpty(logPath)) runDir = Path.GetDirectoryName(logPath);
    if (string.IsNullOrEmpty(logPath)) logPath = Path.Combine(runDir ?? Environment.CurrentDirectory, "claude-events.jsonl");
    paneKey = Environment.GetEnvironmentVariable("ORCA_PANE_KEY");

    string resumedId = GetOpt(args, new string[] { "--resume", "-r" });
    resumed = !string.IsNullOrEmpty(resumedId);
    conversationId = resumed ? resumedId : Guid.NewGuid().ToString();
    pluginDir = GetOpt(args, new string[] { "--plugin-dir" });

    cwd = Environment.CurrentDirectory;
    string slug = Regex.Replace(cwd, "[^a-zA-Z0-9]", "-");
    string projDir = Path.Combine(claudeDir, "projects", slug);
    Directory.CreateDirectory(projDir);
    transcriptPath = Path.Combine(projDir, conversationId + ".jsonl");

    ReadStartupAccount();

    Console.CancelKeyPress += delegate(object sender, ConsoleCancelEventArgs e) {
      var ex = new Dictionary<string, object>();
      ex["conversationId"] = conversationId;
      LogEvent("sigint", ex);
      Environment.Exit(0);
    };

    var st = new Dictionary<string, object>();
    st["argv"] = args;
    st["conversationId"] = conversationId;
    st["resumed"] = resumed;
    LogEvent("start", st);
    AppendTranscript("system", "started account=" + accountTag);

    var ss = new Dictionary<string, object>();
    ss["source"] = resumed ? "resume" : "startup";
    InvokeHook("SessionStart", ss);
    InvokeHook("Stop", null);
    Console.WriteLine("CLAUDE_READY account=" + accountTag + " conv=" + conversationId + " resumed=" + (resumed ? "true" : "false"));
    Console.Write("> ");
    Console.Out.Flush();

    string line;
    while ((line = Console.In.ReadLine()) != null) {
      if (!string.IsNullOrWhiteSpace(line)) {
        HandlePrompt(line);
      }
    }

    var eof = new Dictionary<string, object>();
    eof["conversationId"] = conversationId;
    LogEvent("stdin_close", eof);
    return 0;
  }
}
