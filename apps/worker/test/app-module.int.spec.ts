import 'reflect-metadata';
import { afterAll, describe, expect, it } from 'vitest';
import { Test } from '@nestjs/testing';
import { AppModule } from '../src/app.module';
import { DATA_SOURCE } from '@kb/db';
import { NotifyWorkerService } from '../src/notify/notify-worker.service';

const RUN = process.env.KB_IT === '1';
const d = describe.skipIf(!RUN);

process.env.KB_PG_DB ||= 'kb_test';

/**
 * worker 的 **AppModule 装配测试**——存在的唯一理由是「结构上看不见的那一类故障」。
 *
 * 为什么必须有它：全仓 450 个单测 + 21 个集成文件里，**没有任何一条**引导过 worker 的 AppModule
 * （`NestFactory.createApplicationContext` / `Test.createTestingModule` 在 apps/worker 下只有
 * `main.ts:8` 一处命中）。于是「某个服务的构造签名退化」——多出一个未装饰的 interface 参数
 * （`emitDecoratorMetadata` 记为 `Object`）、或一个既非 token 又非可选的新参数——会让 Nest 在
 * **实例化之前**就抛 `UnknownDependenciesException`，而单元测试用的是 `new XxxService(fakeDs)`，
 * 完全绕过容器，结构上不可能发现。`main.ts` 的 `void bootstrap()` 没有 try/catch，这个异常在
 * Node 22 下是 unhandled rejection ⇒ 进程 exit 1 ⇒ **整个 worker 起不来**
 * （sync/watch/impact/notify/review 五条链路一起停摆，不是「某条链路静默失效」）。
 *
 * 真实事故：`NotifyWorkerService` 的 `deps: NotifyWorkerDeps = {}`（interface 参数）自 T8 起
 * 就带着这个缺陷，潜伏到 T13 才被发现。本文件就是那条「下次立刻变红」的探针。
 *
 * 跑法：与仓库其它集成用例一致，`KB_IT=1 pnpm vitest run`。它**需要真实 PG 与 Redis**——
 * AppModule 的 `dataSourceProvider` 会真的 `.initialize()` 连库，`onModuleInit` 会建 BullMQ
 * 的 Queue/Worker。这里**不**把连接惰性化，也不为它改生产装配：要测的恰恰是「生产的那份装配
 * 能被 Nest 解析」，把被测对象改掉就测不到真实风险了。断言只到「编译成功」为止，不 assert
 * 任何业务行为（业务由各自的领域用例覆盖）。
 */
d('worker AppModule 装配（集成：真实 PG + Redis）', () => {
  let close: (() => Promise<void>) | undefined;

  afterAll(async () => {
    await close?.();
  });

  it('Test.createTestingModule({ imports: [AppModule] }).compile() 成功：每个 provider 的构造签名都能被 Nest 解析', async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    close = () => mod.close();

    // 五个消费者服务都拿到了实例（任何一个的构造签名退化都会让上面 compile() 直接抛，
    // 这一层断言是防止「模块被改成 providers: [] 也能编译通过」的空断言）
    expect(mod.get(DATA_SOURCE)).toBeDefined();
    expect(mod.get(NotifyWorkerService)).toBeInstanceOf(NotifyWorkerService);
  }, 120_000);

  it('NotifyWorkerService 是纯可选注入点：容器给的是 undefined，构造函数默认值兜住（deps={}）', async () => {
    const mod = await Test.createTestingModule({ imports: [AppModule] }).compile();
    close = () => mod.close();

    // 生产从不传第二个参数（deps 只写不读，测试才传 cipher 覆盖）；@Optional() 让 Nest
    // 解析出 undefined，构造函数默认 `{}` 生效 ⇒ `'cipher' in {}` 为 false ⇒ 恒走 cipherFromEnv()
    const svc = mod.get(NotifyWorkerService);
    expect((svc as unknown as { deps: Record<string, unknown> }).deps).toEqual({});
    // 未配主密钥的环境里渠道装配必须降级为空 Map，而不是把 worker 打挂
    await expect(svc.channelsFor(1)).resolves.toBeInstanceOf(Map);
  }, 120_000);
});
