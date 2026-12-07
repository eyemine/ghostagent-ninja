/** @type {import('next').NextConfig} */
const nextConfig = {
  reactStrictMode: true,
  swcMinify: true,
  async headers() {
    return [
      {
        source: '/embed/:path*',
        headers: [
          { key: 'X-Frame-Options',           value: 'ALLOWALL' },
          { key: 'Content-Security-Policy',   value: "frame-ancestors *" },
        ],
      },
    ];
  },
  async rewrites() {
    return [
      {
        source: '/.well-known/agent-card.json',
        destination: '/api/well-known/agent-card.json',
      },
      {
        source: '/.well-known/agent.json',
        destination: '/api/well-known/agent-card.json',
      },
      {
        source: '/frame',
        destination: '/api/farcaster-frame',
      },
    ];
  },
  images: {
    remotePatterns: [
      { protocol: 'https', hostname: 'metadata.ens.domains' },
      { protocol: 'https', hostname: '**.ipfs.dweb.link' },
      { protocol: 'https', hostname: '**.ipfs.nftstorage.link' },
      { protocol: 'https', hostname: 'openseauserdata.com' },
      { protocol: 'https', hostname: '**.amazonaws.com' },
      { protocol: 'https', hostname: 'i.imgur.com' },
      { protocol: 'https', hostname: 'gateway.lighthouse.storage' },
      { protocol: 'https', hostname: 'moccasin-useful-vole-840.mypinata.cloud' },
      { protocol: 'https', hostname: 'ipfs.io' },
      { protocol: 'https', hostname: 'www.pownftmetadata.com' },
      { protocol: 'https', hostname: 'storage.googleapis.com' },
    ],
  },
  webpack: (config, { isServer }) => {
    config.resolve.fallback = {
      ...config.resolve.fallback,
      fs: false,
      net: false,
      tls: false,
    };
    // transformers.js: client bundles must use the browser (WASM) build, not the
    // node build — otherwise webpack tries to bundle onnxruntime-node native bits.
    config.resolve.alias = {
      ...config.resolve.alias,
      'sharp$': false,
      'onnxruntime-node$': false,
    };
    const path = require('path');
    config.resolve.alias['@huggingface/transformers$'] = path.join(
      __dirname,
      'node_modules/@huggingface/transformers/dist/transformers.web.js',
    );
    // ONNX Runtime / transformers.js ship ESM (.mjs) bundles containing
    // import.meta. Next's default Terser setup parses them as CJS and dies.
    // Re-declare the JS minimizer with module:true (ESM-aware parsing).
    // Next 14.2's built-in minimizers are anonymous functions with no mutable
    // options, so the JS minimizer must be replaced wholesale. terser-webpack-
    // plugin@5 is unusable here (drags ajv v8 into a v6-hoisted tree), so this
    // is a small custom minimizer using Next's own bundled Terser. module mode
    // only for .mjs assets (ONNX Runtime/transformers.js ESM bundles contain
    // import.meta); the ordinary .js chunks keep CJS semantics. CSS is left
    // unminified — Tailwind output is already compact.
    config.optimization.minimizer = [
      (compiler) => {
        const { Compilation, sources } = compiler.webpack;
        const { minify } = require('next/dist/compiled/terser');
        compiler.hooks.compilation.tap('EsmMinify', (compilation) => {
          compilation.hooks.processAssets.tapPromise(
            { name: 'EsmMinify', stage: Compilation.PROCESS_ASSETS_STAGE_OPTIMIZE_SIZE },
            async (assets) => {
              for (const [file, source] of Object.entries(assets)) {
                if (!/\.m?js$/.test(file)) continue;
                const result = await minify(
                  { [file]: source.source().toString() },
                  { module: file.endsWith('.mjs'), compress: true, mangle: true },
                );
                if (result.code) compilation.updateAsset(file, new sources.RawSource(result.code));
              }
            },
          );
        });
      },
    ];
    return config;
  },
};

module.exports = nextConfig;
