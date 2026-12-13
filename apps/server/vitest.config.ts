// vitest-pool-workers 配置：在真实的 Workers 运行时（workerd）里跑 API 测试。
//
// 为什么不用 node 环境：API 代码依赖 Workers 专属绑定（D1/R2）与
// Workers 语义的 crypto/caches。@cloudflare/vitest-pool-workers
// 直接在 miniflare 的 workerd 里执行，测试环境与生产一致。
//
// 迁移 SQL 通过虚拟模块注入：workerd 里没有可用的 node:fs，
// 而 vitest.config 在 Node 侧加载，可以在这里读文件再喂给测试代码。
import path from 'node:path';
import { readdirSync, readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import ts from 'typescript';
import { defineWorkersConfig } from '@cloudflare/vitest-pool-workers/config';

const MIGRATIONS_DIR = path.resolve(__dirname, '../../packages/db/migrations');
const ROOT = path.resolve(__dirname, '../..');
const testConfig = ts.parseConfigFileTextToJson('wrangler.jsonc', readFileSync(path.join(ROOT, 'wrangler.jsonc'), 'utf8')).config;
delete testConfig.ai;
delete testConfig.env;
testConfig.observability = { enabled: false };
testConfig.main = path.resolve(ROOT, testConfig.main);
testConfig.assets.directory = path.resolve(ROOT, testConfig.assets.directory);
for (const database of testConfig.d1_databases) database.migrations_dir = path.resolve(ROOT, database.migrations_dir);
const testDirectory = mkdtempSync(path.join(tmpdir(), 'pigeon-worker-tests-'));
const testConfigPath = path.join(testDirectory, 'wrangler.json');
writeFileSync(testConfigPath, JSON.stringify(testConfig));
process.once('exit', () => rmSync(testDirectory, { recursive: true, force: true }));

function loadMigrations(): string {
  const files = readdirSync(MIGRATIONS_DIR).filter((f) => f.endsWith('.sql')).sort();
  return files.map((f) => readFileSync(path.join(MIGRATIONS_DIR, f), 'utf8')).join('\n');
}

/** 虚拟模块：默认导出迁移脚本全文 */
const MIGRATIONS_MODULE_ID = 'virtual:db-migrations';

export default defineWorkersConfig({
  plugins: [
    {
      name: 'virtual-db-migrations',
      resolveId(id) {
        return id === MIGRATIONS_MODULE_ID ? '\0' + MIGRATIONS_MODULE_ID : null;
      },
      load(id) {
        if (id === '\0' + MIGRATIONS_MODULE_ID) {
          // JSON 编码进模板字符串，避免转义陷阱
          const migrations = readdirSync(MIGRATIONS_DIR).filter(f => f.endsWith('.sql')).sort().map(name => ({ name, sql: readFileSync(path.join(MIGRATIONS_DIR, name), 'utf8') }));
          return `export const migrationsSql = ${JSON.stringify(loadMigrations())}; export const migrations = ${JSON.stringify(migrations)};`;
        }
        return null;
      },
    },
  ],
  test: {
    include: ['test/**/*.test.ts'],
    exclude: ['**/node_modules/**', 'test/node/**'],
    setupFiles: ['./test/setup.ts'],
    // CI runner 上 workerd 池的集成测试偶发超过默认 5s（上传/手册/多语言
    // 等多请求用例），余量放宽到 30s，本地不受影响。beforeAll（runMigrations
    // 等）在慢 runner 上也会超默认 10s，同步放宽。
    testTimeout: 30_000,
    hookTimeout: 60_000,
    poolOptions: {
      workers: {
        // Keep a separate Worker runtime per file; D1 storage isolation alone does not reset isolate state.
        singleWorker: false,
        // 测试只用本地模拟器（miniflare bindings 覆盖 + 本地 D1），
        // 显式关掉 remote bindings：wrangler.jsonc 的 AI 绑定无本地模拟器，
        // 默认行为会为它启动 remote proxy session（要求 wrangler 登录），
        // CI 无凭据直接失败。
        remoteBindings: false,
        // ENVIRONMENT 必须显式给 development：wrangler 配置顶层 vars 是生产部署
        // 用的（ENVIRONMENT=production + https 的 APP_URL），测试池按顶层读，
        // 而这里把 APP_URL 覆盖成本地 http —— 两者不一致时 resolveConfiguration
        // 会判定为非本地开发并要求 https，所有走配置解析的请求直接 503。
        miniflare: { bindings: { ENVIRONMENT: 'development', APP_URL: 'http://localhost:8787', SESSION_SECRET: 'test-session-secret', MFA_ENCRYPTION_KEY: Buffer.alloc(32, 7).toString('base64url'), OFFICIAL_CATALOG_ENABLED: 'false', RATE_LIMIT_ENABLED: 'false' } },
        // 配置源已迁到仓库根目录（目录结构重组）
        wrangler: { configPath: testConfigPath },
      },
    },
  },
});
