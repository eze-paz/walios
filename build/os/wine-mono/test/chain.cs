// chain.exe: builds chains for every certificate in the root and CA stores and for signed files, and prints
// everything a caller can see (compare the output of two System.dll). "# " lines are timings, not results.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Security.Cryptography.X509Certificates;
using System.Threading;

static class P {
	static string Show (X509Certificate2 c, X509Certificate2Collection extra, bool user, X509VerificationFlags f)
	{
		var ch = new X509Chain (!user);
		ch.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
		ch.ChainPolicy.VerificationTime = new DateTime (2026, 1, 1);
		ch.ChainPolicy.VerificationFlags = f;
		if (extra != null) ch.ChainPolicy.ExtraStore.AddRange (extra);
		string r;
		try { r = ch.Build (c).ToString (); } catch (Exception e) { return "threw " + e.GetType ().Name; }
		r += " [" + string.Join (",", ch.ChainStatus.Select (s => s.Status.ToString ())) + "]";
		foreach (X509ChainElement e in ch.ChainElements)
			r += "\n   " + e.Certificate.Thumbprint + " " + e.Certificate.Subject + " key " + e.Certificate.HasPrivateKey + " " +
				e.Certificate.NotAfter.Ticks + " " + e.Certificate.Extensions.Count + " " + string.Join (",", e.ChainElementStatus.Select (s => s.Status.ToString ()));
		return r;
	}

	static X509Certificate2Collection Store (StoreName n, StoreLocation l)
	{
		var s = new X509Store (n, l);
		s.Open (OpenFlags.ReadOnly);
		var c = new X509Certificate2Collection (s.Certificates);
		s.Close ();
		return c;
	}

	static void Check (bool ok, string what) { Console.WriteLine ((ok ? "ok   " : "FAIL ") + what); }

	static int Main (string[] a)
	{
		var roots = Store (StoreName.Root, StoreLocation.LocalMachine);
		var all = new List<X509Certificate2> ();
		foreach (X509Certificate2 c in roots) all.Add (c);
		foreach (X509Certificate2 c in Store (StoreName.CertificateAuthority, StoreLocation.LocalMachine)) all.Add (c);
		foreach (string f in a) {
			try { all.Add (new X509Certificate2 (X509Certificate.CreateFromSignedFile (f))); }
			catch (Exception e) { Console.WriteLine (Path.GetFileName (f) + " unsigned: " + e.GetType ().Name); }
		}
		if (all.Count > 40) all = all.Where ((c, i) => i % (all.Count / 30) == 0 || i >= all.Count - a.Length).ToList ();
		var extra = new X509Certificate2Collection ();
		foreach (X509Certificate2 c in Store (StoreName.CertificateAuthority, StoreLocation.LocalMachine)) extra.Add (c);

		var want = new List<string> ();
		var w = Stopwatch.StartNew ();
		foreach (var c in all) {
			string s = Show (c, null, true, X509VerificationFlags.NoFlag) + "\n" + Show (c, extra, false, X509VerificationFlags.AllowUnknownCertificateAuthority);
			want.Add (s);
			Console.WriteLine (c.Subject + "\n  " + s);
		}
		Console.WriteLine ("# " + all.Count * 2 + " chains, " + roots.Count + " roots: " + w.ElapsedMilliseconds + " ms");

		// ten threads at once give the same answers
		int bad = 0;
		w.Restart ();
		var ts = Enumerable.Range (0, 10).Select (t => new Thread (() => {
			for (int i = t; i < all.Count; i += 10)
				if (!want [i].StartsWith (Show (new X509Certificate2 (all [i].RawData), null, true, X509VerificationFlags.NoFlag))) Interlocked.Increment (ref bad);
		})).ToArray ();
		foreach (var t in ts) t.Start ();
		foreach (var t in ts) t.Join ();
		Check (bad == 0, "ten threads");
		Console.WriteLine ("# ten threads: " + w.ElapsedMilliseconds + " ms");

		// a caller that disposes what it was handed breaks nobody else
		foreach (var c in all) {
			var ch = new X509Chain ();
			ch.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
			var mine = new X509Certificate2 (c.RawData);
			try { ch.Build (mine); } catch { continue; }
			for (int i = 0; i < ch.ChainElements.Count; i++) ch.ChainElements [i].Certificate.Reset ();
		}
		GC.Collect (); GC.WaitForPendingFinalizers ();
		bad = 0;
		for (int i = 0; i < all.Count; i++)
			if (!want [i].StartsWith (Show (all [i], null, true, X509VerificationFlags.NoFlag))) bad++;
		Check (bad == 0, "after the caller reset every certificate it got");

		// certificates from ExtraStore come back as the caller's own objects
		var ec = new X509Chain ();
		ec.ChainPolicy.RevocationMode = X509RevocationMode.NoCheck;
		int own = 0, seen = 0;
		foreach (var c in all) {
			ec.Reset (); ec.ChainPolicy.ExtraStore.Clear (); ec.ChainPolicy.ExtraStore.AddRange (roots); ec.ChainPolicy.ExtraStore.AddRange (extra);
			try { ec.Build (c); } catch { continue; }
			for (int i = 1; i < ec.ChainElements.Count; i++) {
				seen++;
				foreach (X509Certificate2 x in ec.ChainPolicy.ExtraStore) if (ReferenceEquals (x, ec.ChainElements [i].Certificate)) { own++; break; }
			}
		}
		Check (own == seen, "ExtraStore objects");
		Console.WriteLine ("ExtraStore elements " + seen);

		// a root removed and added back outside this process is noticed at the next chain
		if (Environment.GetEnvironmentVariable ("CHAIN_EDIT") == "1") {
			X509Certificate2 r = roots.Cast<X509Certificate2> ().First (c => Show (c, null, false, X509VerificationFlags.NoFlag).StartsWith ("True"));
			string file = Path.GetTempFileName ();
			File.WriteAllBytes (file, r.RawData);
			Run ("-delstore Root " + r.Thumbprint);
			Check (Show (r, null, false, X509VerificationFlags.NoFlag).Contains ("UntrustedRoot"), "a removed root is untrusted at once");
			Run ("-addstore Root \"" + file + "\"");
			Check (Show (r, null, false, X509VerificationFlags.NoFlag).StartsWith ("True"), "an added root is trusted at once");
			bad = 0;
			for (int i = 0; i < all.Count; i++)
				if (!want [i].StartsWith (Show (all [i], null, true, X509VerificationFlags.NoFlag))) bad++;
			Check (bad == 0, "all chains as before after the store changed twice");
		}
		return 0;
	}

	static void Run (string args)
	{
		var p = Process.Start (new ProcessStartInfo ("certutil.exe", args) { UseShellExecute = false, RedirectStandardOutput = true, CreateNoWindow = true });
		p.StandardOutput.ReadToEnd ();
		p.WaitForExit ();
		if (p.ExitCode != 0) Console.WriteLine ("FAIL certutil " + p.ExitCode);
	}
}
