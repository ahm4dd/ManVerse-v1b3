import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import {
  ExperimentalProviderList,
  ProviderList,
  ProviderMetadata,
  Providers,
  StableProviderList,
  detectProviderFromUrl,
  isAllowedImageUrl,
  isAllowedProviderUrl,
  isHostAllowed,
  isPrivateOrLoopbackHost,
} from './providers.ts';

describe('provider registry metadata', () => {
  it('contains all 4 providers with stable/experimental partitioning', () => {
    assert.equal(ProviderList.length, 4);
    assert.equal(StableProviderList.length, 4);
    assert.equal(ExperimentalProviderList.length, 0);
    assert.equal(ProviderMetadata[Providers.AsuraScans].baseUrl, 'https://asurascans.com/');
  });
});

describe('isHostAllowed', () => {
  it('matches exact host or leading-dot subdomain and rejects suffix bypasses', () => {
    assert.equal(isHostAllowed('mfcdn.cc', ['mfcdn.cc']), true);
    assert.equal(isHostAllowed('cdn.mfcdn.cc', ['mfcdn.cc']), true);
    assert.equal(isHostAllowed('evilmfcdn.cc', ['mfcdn.cc']), false);
    assert.equal(isHostAllowed('not-asurascans.com', ['asurascans.com']), false);
    assert.equal(isHostAllowed('not-asuracomic.net', ['asuracomic.net']), false);
    assert.equal(
      isHostAllowed('s2.mfcdn9.xyz', ['mfcdn.cc'], [/(^|\.)mfcdn\d+\.xyz$/i]),
      true,
    );
    assert.equal(
      isHostAllowed('evilmfcdn9.xyz', ['mfcdn.cc'], [/(^|\.)mfcdn\d+\.xyz$/i]),
      false,
    );
  });
});

describe('isPrivateOrLoopbackHost', () => {
  it('blocks loopback, RFC1918, link-local, CGNAT, and IPv6 internal hosts', () => {
    const blocked = [
      'localhost',
      'sub.localhost',
      '127.0.0.1',
      '127.10.0.5',
      '10.0.0.1',
      '172.16.0.1',
      '172.31.255.254',
      '192.168.1.10',
      '169.254.169.254',
      '100.64.0.1',
      '0.0.0.0',
      '::1',
      '[::1]',
      '::',
      'fe80::1',
      'fc00::1',
      'fd12::1',
      '::ffff:127.0.0.1',
    ];
    for (const host of blocked) {
      assert.equal(isPrivateOrLoopbackHost(host), true, `expected ${host} to be blocked`);
    }

    const allowed = ['asurascans.com', 'cdn.asurascans.com', 'asuracomic.net', 'gg.asuracomic.net', '172.32.0.1', '8.8.8.8'];
    for (const host of allowed) {
      assert.equal(isPrivateOrLoopbackHost(host), false, `expected ${host} to be allowed`);
    }
  });
});

describe('URL allowlists and detection', () => {
  it('enforces https-only and host allowlists on provider URLs', () => {
    assert.equal(isAllowedProviderUrl('https://asurascans.com/comics/test', Providers.AsuraScans), true);
    assert.equal(isAllowedProviderUrl('https://asuracomic.net/series/test', Providers.AsuraScans), true);
    assert.equal(isAllowedProviderUrl('http://asurascans.com/comics/test', Providers.AsuraScans), false);
    assert.equal(isAllowedProviderUrl('file:///etc/passwd'), false);
    assert.equal(isAllowedProviderUrl('https://127.0.0.1/series/test'), false);
    assert.equal(isAllowedProviderUrl('https://evilasurascans.com/comics/test'), false);
    assert.equal(isAllowedProviderUrl('https://evilasuracomic.net/series/test'), false);
  });

  it('enforces image host allowlists and rejects suffix spoofs', () => {
    assert.equal(isAllowedImageUrl('https://cdn.asurascans.com/asura-images/chapters/1/001.webp', Providers.AsuraScans), true);
    assert.equal(isAllowedImageUrl('https://gg.asuracomic.net/img/1.webp', Providers.AsuraScans), true);
    assert.equal(isAllowedImageUrl('https://s1.mfcdn3.xyz/page.jpg', Providers.MangaFire), true);
    assert.equal(isAllowedImageUrl('https://evilmfcdn.cc/page.jpg', Providers.MangaFire), false);
    assert.equal(isAllowedImageUrl('https://evilmfcdn3.xyz/page.jpg'), false);
    assert.equal(isAllowedImageUrl('http://tnlycdn.com/1.jpg', Providers.Toonily), false);
  });

  it('detects providers from known site and CDN hosts', () => {
    assert.equal(detectProviderFromUrl('https://asurascans.com/comics/foo'), Providers.AsuraScans);
    assert.equal(detectProviderFromUrl('https://cdn.asurascans.com/asura-images/covers/foo.webp'), Providers.AsuraScans);
    assert.equal(detectProviderFromUrl('https://asuracomic.net/series/foo'), Providers.AsuraScans);
    assert.equal(detectProviderFromUrl('https://mangagg.me/comic/bar'), Providers.MangaGG);
    assert.equal(detectProviderFromUrl('https://tnlycdn.com/chapters/1.jpg'), Providers.Toonily);
    assert.equal(detectProviderFromUrl('https://s3.mfcdn4.xyz/pages/1.jpg'), Providers.MangaFire);
    assert.equal(detectProviderFromUrl('https://example.com/nope'), null);
  });
});
