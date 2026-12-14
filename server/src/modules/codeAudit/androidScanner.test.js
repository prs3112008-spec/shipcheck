import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs/promises';
import AdmZip from 'adm-zip';
import { MAX_APK_ENTRIES, scanAndroidApk, scanAndroidProject } from './androidScanner.js';

function buildMinimalAxml({ strings, tagName, attrs }) {
  // Encode UTF-16LE RES_STRING_POOL_TYPE (0x0001)
  const stringBuffers = strings.map((str) => {
    const strBytes = Buffer.from(str, 'utf16le');
    const rec = Buffer.alloc(4 + strBytes.length);
    rec.writeUInt16LE(str.length, 0);
    strBytes.copy(rec, 2);
    rec.writeUInt16LE(0, 2 + strBytes.length);
    return rec;
  });

  const offsets = Buffer.alloc(strings.length * 4);
  let cursor = 0;
  stringBuffers.forEach((buf, idx) => {
    offsets.writeUInt32LE(cursor, idx * 4);
    cursor += buf.length;
  });

  const rawPoolData = Buffer.concat(stringBuffers);
  const padLen = (4 - (rawPoolData.length % 4)) % 4;
  const poolHeaderSize = 28;
  const stringsStart = poolHeaderSize + offsets.length;
  const poolChunkSize = stringsStart + rawPoolData.length + padLen;

  const poolBuf = Buffer.alloc(poolChunkSize);
  poolBuf.writeUInt16LE(0x0001, 0);
  poolBuf.writeUInt16LE(poolHeaderSize, 2);
  poolBuf.writeUInt32LE(poolChunkSize, 4);
  poolBuf.writeUInt32LE(strings.length, 8);
  poolBuf.writeUInt32LE(0, 12); // styleCount
  poolBuf.writeUInt32LE(0, 16); // UTF-16LE flags
  poolBuf.writeUInt32LE(stringsStart, 20);
  poolBuf.writeUInt32LE(0, 24);
  offsets.copy(poolBuf, poolHeaderSize);
  rawPoolData.copy(poolBuf, stringsStart);

  // Encode RES_XML_START_ELEMENT_TYPE (0x0102)
  const startElemSize = 36 + attrs.length * 20;
  const startBuf = Buffer.alloc(startElemSize);
  startBuf.writeUInt16LE(0x0102, 0);
  startBuf.writeUInt16LE(16, 2);
  startBuf.writeUInt32LE(startElemSize, 4);
  startBuf.writeUInt32LE(1, 8);
  startBuf.writeInt32LE(-1, 12);
  startBuf.writeInt32LE(-1, 16);
  startBuf.writeInt32LE(strings.indexOf(tagName), 20);
  startBuf.writeUInt16LE(20, 24);
  startBuf.writeUInt16LE(20, 26);
  startBuf.writeUInt16LE(attrs.length, 28);

  attrs.forEach((attr, idx) => {
    const base = 36 + idx * 20;
    startBuf.writeInt32LE(-1, base);
    startBuf.writeInt32LE(strings.indexOf(attr.name), base + 4);
    startBuf.writeInt32LE(-1, base + 8);
    startBuf.writeUInt8(0x08, base + 12);
    startBuf.writeUInt8(0x12, base + 15); // TYPE_INT_BOOLEAN
    startBuf.writeInt32LE(attr.boolValue ? -1 : 0, base + 16);
  });

  const endBuf = Buffer.alloc(24);
  endBuf.writeUInt16LE(0x0103, 0);
  endBuf.writeUInt16LE(16, 2);
  endBuf.writeUInt32LE(24, 4);
  endBuf.writeInt32LE(-1, 16);
  endBuf.writeInt32LE(strings.indexOf(tagName), 20);

  const fileHeader = Buffer.alloc(8);
  const totalSize = 8 + poolBuf.length + startBuf.length + endBuf.length;
  fileHeader.writeUInt16LE(0x0003, 0);
  fileHeader.writeUInt16LE(8, 2);
  fileHeader.writeUInt32LE(totalSize, 4);

  return Buffer.concat([fileHeader, poolBuf, startBuf, endBuf]);
}

describe('androidScanner', () => {
  it('audits compiled binary AXML manifest, DEX secrets, cleartext URLs, and debug cert in .apk', async () => {
    const zip = new AdmZip();
    const binaryManifest = buildMinimalAxml({
      strings: ['application', 'debuggable', 'allowBackup', 'usesCleartextTraffic'],
      tagName: 'application',
      attrs: [
        { name: 'debuggable', boolValue: true },
        { name: 'allowBackup', boolValue: true },
        { name: 'usesCleartextTraffic', boolValue: true },
      ],
    });
    zip.addFile('AndroidManifest.xml', binaryManifest);
    zip.addFile(
      'classes.dex',
      Buffer.from(
        'dex\n035\0\x00\x00\x00AIzaSyD1234567890abcdefghijklmnopqrstuv\0http://api.insecure-vote.example/v1/cast\0setJavaScriptEnabled\0addJavascriptInterface\0AES/ECB/PKCS5Padding\0'
      )
    );
    zip.addFile('META-INF/CERT.RSA', Buffer.from('0\x82\x01CN=Android Debug\0OU=Android'));

    const res = await scanAndroidApk(zip.toBuffer(), 'voting-debug.apk');
    assert.equal(res.isAndroidProject, true);
    assert.ok(res.score < 50);

    const titles = res.findings.map((f) => f.title);
    assert.ok(titles.some((t) => t.includes('debuggable="true"')));
    assert.ok(titles.some((t) => t.includes('allowBackup="true"')));
    assert.ok(titles.some((t) => t.includes('Cleartext HTTP traffic')));
    assert.ok(titles.some((t) => t.includes('Google / Firebase API Key')));
    assert.ok(titles.some((t) => t.includes('cleartext http:// endpoint')));
    assert.ok(titles.some((t) => t.includes('WebView')));
    assert.ok(titles.some((t) => t.includes('legacy crypto/TLS algorithm')));
    assert.ok(titles.some((t) => t.includes('Android Debug certificate')));
    assert.ok(res.findings.every((f) => f.module === 'androidAudit' && f.cweId && f.owaspCategory));
  });

  it('ignores XMP/XML namespace http:// URIs and reports legacy SDK cipher/TLS strings in DEX as INFO', async () => {
    const zip = new AdmZip();
    zip.addFile(
      'AndroidManifest.xml',
      Buffer.from('<manifest package="com.camera.app"><application android:allowBackup="false" /></manifest>')
    );
    zip.addFile(
      'classes.dex',
      Buffer.from(
        'http://ns.adobe.com/xap/1.0/\0http://xmlpull.org/v1/doc/\0http://purl.org/dc/elements/1.1/\0http://10.0.2.2:8080/dev\0'
      )
    );
    zip.addFile(
      'classes2.dex',
      Buffer.from(
        'okhttp3/internal/cache\0com/android/volley\0AES/ECB/PKCS5Padding\0ALLOW_ALL_HOSTNAME_VERIFIER\0DESede\0MD5\0SHA-1\0androidx/camera/core\0'
      )
    );

    const res = await scanAndroidApk(zip.toBuffer(), 'camera-release.apk');
    assert.equal(res.isAndroidProject, true);
    assert.equal(
      res.findings.some((f) => f.cweId === 'CWE-319'),
      false
    );

    const dexLegacyFindings = res.findings.filter((f) => f.cweId === 'CWE-327');
    assert.equal(dexLegacyFindings.length, 1);
    assert.equal(dexLegacyFindings[0].severity, 'info');
    assert.match(
      dexLegacyFindings[0].title,
      /Third-party SDK or bytecode reference to legacy crypto\/TLS algorithm/
    );
    assert.equal(res.score, 100);
  });

  it('flags AES/ECB and ALLOW_ALL_HOSTNAME_VERIFIER in app Java/Kotlin source code as HIGH', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shipcheck-android-src-tls-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'app/src/main/java/com/vote/app'), { recursive: true });
      await fs.writeFile(
        path.join(tmpDir, 'app/src/main/AndroidManifest.xml'),
        '<manifest package="com.vote.app"><application android:allowBackup="false" /></manifest>'
      );
      await fs.writeFile(
        path.join(tmpDir, 'app/src/main/java/com/vote/app/UnsafeTls.java'),
        `package com.vote.app;
        import org.apache.http.conn.ssl.SSLSocketFactory;
        public class UnsafeTls {
          public Object verifier() { return SSLSocketFactory.ALLOW_ALL_HOSTNAME_VERIFIER; }
        }`
      );
      await fs.writeFile(
        path.join(tmpDir, 'app/src/main/java/com/vote/app/WeakCipher.kt'),
        `package com.vote.app
        import javax.crypto.Cipher
        class WeakCipher {
          fun encrypt(): Cipher = Cipher.getInstance("AES/ECB/PKCS5Padding")
        }`
      );

      const res = await scanAndroidProject(tmpDir);
      const cryptoFindings = res.findings.filter((f) => f.cweId === 'CWE-327');
      assert.equal(cryptoFindings.length, 2);
      assert.ok(cryptoFindings.every((f) => f.severity === 'high'));
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('rejects APK files exceeding 500 entries before reading payload contents', async () => {
    const zip = new AdmZip();
    for (let i = 0; i <= MAX_APK_ENTRIES; i += 1) {
      zip.addFile(`res/raw/item_${i}.txt`, Buffer.from('ok'));
    }

    await assert.rejects(scanAndroidApk(zip.toBuffer(), 'bomb.apk'), (err) => {
      assert.equal(err.statusCode, 400);
      assert.match(err.message, /500/);
      return true;
    });
  });

  it('audits Android source repositories for exported components, WebView, weak crypto, and cleartext traffic', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shipcheck-android-repo-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'app/src/main/java/com/vote/app'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'app/src/main/res/xml'), { recursive: true });

      await fs.writeFile(
        path.join(tmpDir, 'app/src/main/AndroidManifest.xml'),
        `<manifest package="com.vote.app">
          <application android:allowBackup="true" android:debuggable="true">
            <activity android:name=".MainActivity" android:exported="true">
              <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
              </intent-filter>
            </activity>
            <receiver android:name=".VoteSyncReceiver" android:exported="true" />
          </application>
        </manifest>`
      );

      await fs.writeFile(
        path.join(tmpDir, 'app/src/main/res/xml/network_security_config.xml'),
        `<network-security-config>
          <base-config cleartextTrafficPermitted="true" />
        </network-security-config>`
      );

      await fs.writeFile(
        path.join(tmpDir, 'app/src/main/java/com/vote/app/VoteWebActivity.kt'),
        `package com.vote.app
        import android.webkit.WebView
        import java.security.MessageDigest
        import javax.net.ssl.HostnameVerifier

        class VoteWebActivity {
          fun init(webView: WebView) {
            webView.settings.javaScriptEnabled = true
            webView.addJavascriptInterface(this, "AndroidBridge")
            val md = MessageDigest.getInstance("MD5")
            val hv = HostnameVerifier { _, _ -> true }
            val endpoint = "http://api.vote-backend.org/ballot"
          }
        }`
      );

      const res = await scanAndroidProject(tmpDir);
      assert.equal(res.isAndroidProject, true);
      assert.ok(res.findings.some((f) => f.cweId === 'CWE-489'));
      assert.ok(res.findings.some((f) => f.cweId === 'CWE-921'));
      assert.ok(res.findings.some((f) => f.cweId === 'CWE-926' && f.title.includes('VoteSyncReceiver')));
      assert.equal(
        res.findings.some((f) => f.cweId === 'CWE-926' && f.title.includes('MainActivity')),
        false
      );
      assert.ok(res.findings.some((f) => f.cweId === 'CWE-319'));
      assert.ok(res.findings.some((f) => f.cweId === 'CWE-749'));
      assert.ok(res.findings.some((f) => f.cweId === 'CWE-327'));
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('ignores boilerplate doc URLs in Android comments while flagging real http:// API endpoints', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shipcheck-android-docs-'));
    try {
      await fs.mkdir(path.join(tmpDir, 'app/src/test/java/com/vote/app'), { recursive: true });
      await fs.mkdir(path.join(tmpDir, 'app/src/main/java/com/vote/app'), { recursive: true });

      await fs.writeFile(
        path.join(tmpDir, 'app/src/main/AndroidManifest.xml'),
        `<manifest package="com.vote.app">
          <application android:allowBackup="false" />
        </manifest>`
      );

      await fs.writeFile(
        path.join(tmpDir, 'app/src/test/java/com/vote/app/ExampleUnitTest.kt'),
        `package com.vote.app
        /**
         * Example local unit test, which will execute on the development machine (host).
         * See [testing documentation](http://d.android.com/tools/testing).
         */
        class ExampleUnitTest {
          // Reference: http://developer.android.com/guide/topics/testing
        }`
      );

      const cleanRes = await scanAndroidProject(tmpDir);
      assert.equal(cleanRes.isAndroidProject, true);
      assert.equal(
        cleanRes.findings.some((f) => f.cweId === 'CWE-319'),
        false
      );

      await fs.writeFile(
        path.join(tmpDir, 'app/src/main/java/com/vote/app/ApiClient.kt'),
        `package com.vote.app
        object ApiClient {
          const val BASE_URL = "http://api.example.com/v1/ballots"
        }`
      );

      const flaggedRes = await scanAndroidProject(tmpDir);
      assert.equal(
        flaggedRes.findings.some(
          (f) => f.cweId === 'CWE-319' && f.target_location.includes('ApiClient.kt')
        ),
        true
      );
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });

  it('returns isAndroidProject: false for standard web projects', async () => {
    const tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'shipcheck-web-repo-'));
    try {
      await fs.writeFile(path.join(tmpDir, 'package.json'), '{"name":"web-app"}');
      const res = await scanAndroidProject(tmpDir);
      assert.equal(res.isAndroidProject, false);
      assert.equal(res.score, 100);
      assert.equal(res.findings.length, 0);
    } finally {
      await fs.rm(tmpDir, { recursive: true, force: true });
    }
  });
});
