<%@ WebHandler Language="C#" Class="AgniPurchase" %>
<%@ Assembly Name="System.Web.Extensions, Version=4.0.0.0, Culture=neutral, PublicKeyToken=31bf3856ad364e35" %>

// =====================================================================
// Agni - Google Play purchase check
//
// The game posts { productId, purchaseToken } here after a player buys
// "Remove ads" in the Google Play app. This page asks Google whether the
// purchase is real and then "acknowledges" it. Google refunds purchases
// that are not acknowledged within 3 days.
//
// Settings live in Web.config <appSettings>:
//   AgniPlayPackage   - the Android package name, e.g. com.rudrasofttech.agni
//   AgniPlayProductId - the in-app product ID, e.g. remove_ads
//   AgniPlayKeyFile   - full path to the Google service-account JSON key.
//                       Keep it OUTSIDE the website folder.
//
// Requires .NET Framework 4.6.2 or later (your site uses 4.8).
// =====================================================================

using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Web;
using System.Web.Configuration;
using System.Web.Script.Serialization;

public class AgniPurchase : IHttpHandler
{
    public bool IsReusable { get { return true; } }

    public void ProcessRequest(HttpContext context)
    {
        var res = context.Response;
        res.ContentType = "application/json";
        res.Cache.SetCacheability(HttpCacheability.NoCache);

        if (context.Request.HttpMethod != "POST")
        {
            res.StatusCode = 405;
            Write(res, false, "POST only");
            return;
        }

        try
        {
            string body;
            using (var reader = new StreamReader(context.Request.InputStream, Encoding.UTF8))
                body = reader.ReadToEnd();
            if (body.Length > 4096) throw new ArgumentException("Request too large");

            var json = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(body);
            string productId = json != null && json.ContainsKey("productId") ? Convert.ToString(json["productId"]) : "";
            string token = json != null && json.ContainsKey("purchaseToken") ? Convert.ToString(json["purchaseToken"]) : "";

            string allowedProduct = WebConfigurationManager.AppSettings["AgniPlayProductId"] ?? "remove_ads";
            if (productId != allowedProduct)
                throw new ArgumentException("Unknown product");
            if (!Regex.IsMatch(token ?? "", @"^[A-Za-z0-9._:\-]{10,1000}$"))
                throw new ArgumentException("Bad purchase token");

            string package = WebConfigurationManager.AppSettings["AgniPlayPackage"];
            string keyFile = WebConfigurationManager.AppSettings["AgniPlayKeyFile"];
            if (string.IsNullOrEmpty(package) || string.IsNullOrEmpty(keyFile))
                throw new InvalidOperationException("AgniPlayPackage / AgniPlayKeyFile missing in Web.config");

            var result = PlayApi.VerifyAndAcknowledge(package, productId, token, keyFile);
            res.StatusCode = result == "ok" ? 200 : 402;
            Write(res, result == "ok", result);
        }
        catch (ArgumentException ex)
        {
            res.StatusCode = 400;
            Write(res, false, ex.Message);
        }
        catch (Exception ex)
        {
            // Details go to the server's trace log, not to the player.
            System.Diagnostics.Trace.TraceError("Agni purchase check failed: " + ex);
            res.StatusCode = 500;
            Write(res, false, "server error");
        }
    }

    static void Write(HttpResponse res, bool ok, string status)
    {
        res.Write(new JavaScriptSerializer().Serialize(new Dictionary<string, object> {
            { "ok", ok }, { "status", status }
        }));
    }
}

public static class PlayApi
{
    public static string ApiBase = "https://androidpublisher.googleapis.com/androidpublisher/v3/applications/";
    const string Scope = "https://www.googleapis.com/auth/androidpublisher";

    static readonly object TokenLock = new object();
    static string cachedToken;
    static DateTime cachedTokenExpires = DateTime.MinValue;

    // Returns "ok", "pending" (payment not completed yet, e.g. cash
    // payment) or "not-purchased" (cancelled/refunded).
    public static string VerifyAndAcknowledge(string package, string productId, string purchaseToken, string keyFile)
    {
        string url = ApiBase + Uri.EscapeDataString(package) + "/purchases/products/" +
                     Uri.EscapeDataString(productId) + "/tokens/" + Uri.EscapeDataString(purchaseToken);
        string access = GetAccessToken(keyFile);

        var purchase = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(Http("GET", url, access, null, null));

        // purchaseState: 0 = purchased, 1 = cancelled, 2 = pending
        int state = purchase.ContainsKey("purchaseState") ? Convert.ToInt32(purchase["purchaseState"]) : 0;
        if (state == 2) return "pending";
        if (state != 0) return "not-purchased";

        // acknowledgementState: 0 = not yet acknowledged, 1 = acknowledged
        int ack = purchase.ContainsKey("acknowledgementState") ? Convert.ToInt32(purchase["acknowledgementState"]) : 0;
        if (ack == 0)
            Http("POST", url + ":acknowledge", access, "application/json", "{}");

        return "ok";
    }

    // OAuth access token for the service account (cached ~55 minutes).
    public static string GetAccessToken(string keyFile)
    {
        lock (TokenLock)
        {
            if (cachedToken != null && DateTime.UtcNow < cachedTokenExpires) return cachedToken;

            var key = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(keyFile));
            string email = (string)key["client_email"];
            string tokenUri = key.ContainsKey("token_uri") ? (string)key["token_uri"] : "https://oauth2.googleapis.com/token";
            string assertion = CreateJwt(email, tokenUri, (string)key["private_key"]);

            string form = "grant_type=" + Uri.EscapeDataString("urn:ietf:params:oauth:grant-type:jwt-bearer") +
                          "&assertion=" + Uri.EscapeDataString(assertion);
            var resp = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(
                Http("POST", tokenUri, null, "application/x-www-form-urlencoded", form));

            cachedToken = (string)resp["access_token"];
            int expiresIn = resp.ContainsKey("expires_in") ? Convert.ToInt32(resp["expires_in"]) : 3600;
            cachedTokenExpires = DateTime.UtcNow.AddSeconds(Math.Max(60, expiresIn - 300));
            return cachedToken;
        }
    }

    public static string CreateJwt(string email, string audience, string privateKeyPem)
    {
        long now = (long)(DateTime.UtcNow - new DateTime(1970, 1, 1, 0, 0, 0, DateTimeKind.Utc)).TotalSeconds;
        var ser = new JavaScriptSerializer();
        string header = ser.Serialize(new Dictionary<string, object> { { "alg", "RS256" }, { "typ", "JWT" } });
        string claims = ser.Serialize(new Dictionary<string, object> {
            { "iss", email }, { "scope", Scope }, { "aud", audience }, { "iat", now }, { "exp", now + 3600 }
        });
        string unsigned = B64Url(Encoding.UTF8.GetBytes(header)) + "." + B64Url(Encoding.UTF8.GetBytes(claims));

        using (RSA rsa = RSA.Create())
        {
            rsa.ImportParameters(Pkcs8.ReadRsaKey(privateKeyPem));
            byte[] sig = rsa.SignData(Encoding.ASCII.GetBytes(unsigned), HashAlgorithmName.SHA256, RSASignaturePadding.Pkcs1);
            return unsigned + "." + B64Url(sig);
        }
    }

    static string B64Url(byte[] b)
    {
        return Convert.ToBase64String(b).TrimEnd('=').Replace('+', '-').Replace('/', '_');
    }

    static string Http(string method, string url, string bearer, string contentType, string body)
    {
        ServicePointManager.SecurityProtocol |= SecurityProtocolType.Tls12;
        var req = (HttpWebRequest)WebRequest.Create(url);
        req.Method = method;
        req.Timeout = 15000;
        if (bearer != null) req.Headers["Authorization"] = "Bearer " + bearer;
        if (body != null)
        {
            byte[] data = Encoding.UTF8.GetBytes(body);
            req.ContentType = contentType;
            req.ContentLength = data.Length;
            using (var s = req.GetRequestStream()) s.Write(data, 0, data.Length);
        }
        try
        {
            using (var resp = (HttpWebResponse)req.GetResponse())
            using (var r = new StreamReader(resp.GetResponseStream()))
                return r.ReadToEnd();
        }
        catch (WebException ex)
        {
            string detail = "";
            if (ex.Response != null)
                using (var r = new StreamReader(ex.Response.GetResponseStream())) detail = r.ReadToEnd();
            // The URL contains the purchase token, so it is not logged.
            throw new Exception(method + " to Google failed: " + ex.Message + " " + detail, ex);
        }
    }
}

// Reads the "-----BEGIN PRIVATE KEY-----" (PKCS#8) RSA key found in a
// Google service-account JSON file, without needing extra libraries.
public static class Pkcs8
{
    public static RSAParameters ReadRsaKey(string pem)
    {
        string b64 = Regex.Replace(pem, @"-----[^-]+-----|\s", "");
        var outer = new Der(Convert.FromBase64String(b64));
        var seq = outer.Sequence();
        seq.Integer();                       // version
        seq.Sequence();                      // algorithm identifier (rsaEncryption)
        var rsaKey = new Der(seq.OctetString()).Sequence();
        rsaKey.Integer();                    // version
        byte[] n = rsaKey.Integer(), e = rsaKey.Integer(), d = rsaKey.Integer(),
               p = rsaKey.Integer(), q = rsaKey.Integer(),
               dp = rsaKey.Integer(), dq = rsaKey.Integer(), qi = rsaKey.Integer();

        int len = n.Length, half = (len + 1) / 2;
        return new RSAParameters {
            Modulus = n, Exponent = e, D = Pad(d, len),
            P = Pad(p, half), Q = Pad(q, half),
            DP = Pad(dp, half), DQ = Pad(dq, half), InverseQ = Pad(qi, half)
        };
    }

    static byte[] Pad(byte[] b, int len)
    {
        if (b.Length == len) return b;
        if (b.Length > len) throw new FormatException("Unexpected RSA key component size");
        var r = new byte[len];
        Buffer.BlockCopy(b, 0, r, len - b.Length, b.Length);
        return r;
    }

    class Der
    {
        readonly byte[] buf; int pos; readonly int end;
        public Der(byte[] b) : this(b, 0, b.Length) { }
        Der(byte[] b, int start, int length) { buf = b; pos = start; end = start + length; }

        byte[] Read(byte tag, out int start, out int length)
        {
            if (pos >= end || buf[pos] != tag) throw new FormatException("Unexpected key format");
            pos++;
            length = buf[pos++];
            if ((length & 0x80) != 0)
            {
                int count = length & 0x7f; length = 0;
                for (int i = 0; i < count; i++) length = (length << 8) | buf[pos++];
            }
            start = pos; pos += length;
            return buf;
        }

        public Der Sequence() { int s, l; Read(0x30, out s, out l); return new Der(buf, s, l); }

        public byte[] OctetString()
        {
            int s, l; Read(0x04, out s, out l);
            var r = new byte[l]; Buffer.BlockCopy(buf, s, r, 0, l); return r;
        }

        // Unsigned big-endian integer (leading 0x00 sign byte removed).
        public byte[] Integer()
        {
            int s, l; Read(0x02, out s, out l);
            while (l > 1 && buf[s] == 0) { s++; l--; }
            var r = new byte[l]; Buffer.BlockCopy(buf, s, r, 0, l); return r;
        }
    }
}
