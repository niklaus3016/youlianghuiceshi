import { ref, onMounted, onUnmounted } from 'vue';
import GDTAd from '../plugins/GDTAdPlugin';

declare global {
  interface Window {
    gdt?: any;
    _gdt?: any;
  }
}

interface AdConfig {
  appId: string;
  slotIds: string[];
}

// ========== DEBUG 日志工具 ==========
const TAG = '[BIDDING]';
const t = () => new Date().toISOString().substr(11, 12); // HH:mm:ss.SSS 简写
const dbg = (...args: any[]) => console.log(`${TAG} ${t()}`, ...args);
const dbgWarn = (...args: any[]) => console.warn(`${TAG} ${t()}`, ...args);
const dbgError = (...args: any[]) => console.error(`${TAG} ${t()}`, ...args);
// ====================================

const isLoaded = ref(false);
const isAdSdkReady = ref(false);

// 竞价结果收集
interface SlotResult {
  adId: string;
  ecpm: number;          // SDK 真实出价（单位：分）
  success: boolean;       // 是否加载成功
  error?: string;
  timestamp?: number;     // 收到结果的时间戳
}

export function useAdManager(config: AdConfig) {
  // ========== 竞价底价配置 ==========
  const SLOT_BID_FLOORS: Record<string, number> = {
    '6404872355413832': 300,
    '1404270325011833': 200,
    '6414976315512838': 100,
    '6474374385219869': 50,
    '4454679315515970': 20,
    '5404275375112941': 0
  };

  // 底价配置反向查：底价→slotIds（打印用）
  const FLOOR_DESC: Record<string, string> = {};
  for (const [sid, floor] of Object.entries(SLOT_BID_FLOORS)) {
    FLOOR_DESC[sid] = `floor=${floor}`;
  }
  // ====================================

  const activeListeners: { remove: () => void; eventName: string }[] = [];

  const registerListener = (eventName: string, handler: (payload: any) => void) => {
    dbg('📡 addListener:', eventName);
    GDTAd.addListener(eventName, handler);
    activeListeners.push({
      eventName,
      remove: () => {
        try { GDTAd.removeListener(eventName, handler); dbg('📡 removeListener:', eventName); } catch (e) {}
      }
    });
  };

  const cleanupAllListeners = () => {
    dbg(`🧹 cleanupAllListeners — 当前 ${activeListeners.length} 个监听者`);
    activeListeners.forEach(l => { try { l.remove(); } catch (e) {} });
    activeListeners.length = 0;
  };

  const isNativeApp = (): boolean => {
    return typeof window !== 'undefined' &&
           (window as any).Capacitor?.getPlatform() === 'android';
  };

  const initializeAdSdk = async () => {
    dbg('initializeAdSdk 开始, window=', typeof window);
    if (typeof window === 'undefined') { dbg('❌ window undefined, abort'); return; }
    try {
      const isNative = isNativeApp();
      dbg('initializeAdSdk isNativeApp:', isNative);
      if (isNative) {
        dbg('✅ 原生 Android 环境，C2S 竞价模式就绪');
        isAdSdkReady.value = true;
        isLoaded.value = true;
      } else {
        dbg('⚠️ Web 环境，竞价不可用');
        isLoaded.value = true;
        isAdSdkReady.value = false;
      }
    } catch (error) {
      dbgError('initializeAdSdk 异常:', error);
      isLoaded.value = true;
      isAdSdkReady.value = false;
    }
  };

  // ========== 核心：C2S 客户端竞价 ==========
  const showAd = async (): Promise<{ ecpm: number; slotId: string }> => {
    const sessStart = Date.now();
    const sessId = Math.random().toString(36).substr(2, 8);
    dbg('═══════════════════════════════════════════════');
    dbg(`🚀 showAd START session=${sessId}`);
    dbg('═══════════════════════════════════════════════');

    if (!config.slotIds?.length) throw new Error('广告位配置为空');
    if (!isNativeApp()) throw new Error('Web 环境不支持原生广告');

    const slotIds = [...config.slotIds];

    // 打印完整配置
    dbg(`📋 配置总览: appId=${config.appId}, slotCount=${slotIds.length}`);
    for (const sid of slotIds) {
      dbg(`   • ${sid}  ${FLOOR_DESC[sid] ?? 'floor=?'}`);
    }

    return new Promise(async (resolve, reject) => {
      let sessionDone = false;
      const finishSession = () => { sessionDone = true; dbg(`🏁 session ${sessId} done`); };

      // ---------- 1. 清理 ----------
      dbg('── Step 1/7: 清理上次实例 ──');
      try {
        await GDTAd.clearAllAds();
        cleanupAllListeners();
        dbg('✅ clearAllAds + cleanupAllListeners 完成');
      } catch (e) {
        dbgWarn('clearAllAds 异常（忽略）:', e);
      }

      // ---------- 2. 并发加载 ----------
      dbg('── Step 2/7: 并发加载 + 收集出价 ──');
      const results = new Map<string, SlotResult>();
      for (const adId of slotIds) results.set(adId, { adId, ecpm: 0, success: false });

      const ADLOAD_START = Date.now();
      const slotLoadStart: Record<string, number> = {};

      // 注册 onADLoad
      registerListener('onADLoad', (payload: any) => {
        if (sessionDone) { dbgWarn('⚠️ onADLoad 收到但 sessionDone，忽略:', payload?.adId); return; }
        const adId = payload?.adId;
        if (!adId) { dbgWarn('⚠️ onADLoad payload 缺 adId:', JSON.stringify(payload)); return; }
        if (!results.has(adId)) { dbgWarn('⚠️ onADLoad adId 不在本批次:', adId); return; }

        const ecpm = Number(payload.ecpm) || 0;
        const ecpmLevel = payload.ecpmLevel;
        const mp = payload.mp;
        const requestId = payload.requestId;
        const delay = slotLoadStart[adId] ? (Date.now() - slotLoadStart[adId]) : '?';

        results.set(adId, { adId, ecpm, success: true, timestamp: Date.now() });

        dbg(`💰 [${adId}] ✅ onADLoad  +${delay}ms  SDK eCPM=${ecpm}分  level=${ecpmLevel}  mp=${mp}  rid=${requestId}`);
        logProgress(results, slotIds, ADLOAD_START);
      });

      // 注册 onError
      registerListener('onError', (payload: any) => {
        if (sessionDone) { dbgWarn('⚠️ onError 收到但 sessionDone:', payload?.adId); return; }
        const adId = payload?.adId;
        if (!adId) { dbgWarn('⚠️ onError payload 缺 adId:', JSON.stringify(payload)); return; }
        if (!results.has(adId)) { dbgWarn('⚠️ onError adId 不在本批次:', adId); return; }

        const errCode = payload?.errorCode;
        const errMsg = payload?.error || '未知';
        const delay = slotLoadStart[adId] ? (Date.now() - slotLoadStart[adId]) : '?';

        results.set(adId, { adId, ecpm: 0, success: false, error: errMsg, timestamp: Date.now() });
        dbg(`❌ [${adId}] ✗ onError +${delay}ms  code=${errCode}  msg="${errMsg}"`);
        logProgress(results, slotIds, ADLOAD_START);
      });

      // 并发发起
      const loadPromises = slotIds.map(adId => {
        const bidFloor = SLOT_BID_FLOORS[adId] ?? 0;
        slotLoadStart[adId] = Date.now();
        dbg(`🚀 loadRewardVideoAd(${adId})  bidFloor=${bidFloor}  ${FLOOR_DESC[adId] ?? ''}`);
        return GDTAd.loadRewardVideoAd({ adId, bidFloor })
          .then(() => dbg(`   ✅ loadRewardVideoAd resolve [${adId}] — 请求已发给 Android`))
          .catch(err => { dbgError(`   ❌ loadRewardVideoAd reject [${adId}]:`, err); });
      });

      dbg(`🚀 并发发起 ${slotIds.length} 个加载请求，等待全部 promise resolve...`);
      await Promise.all(loadPromises);
      dbg(`✅ 所有 loadRewardVideoAd promise 已 resolve  (距 showAd start +${Date.now() - sessStart}ms)`);

      // ---------- 3. 等待竞价收敛 ----------
      dbg('── Step 3/7: 等待竞价收敛（最多 3000ms） ──');
      const BIDDING_TIMEOUT = 3000;
      const deadline = Date.now() + BIDDING_TIMEOUT;
      const waitStart = Date.now();

      const waitForBidding = new Promise<void>((resolveWait) => {
        let pollCount = 0;
        const checkDone = () => {
          pollCount++;
          const hasSuccess = Array.from(results.values()).some(r => r.success);
          const allHaveResult = slotIds.every(adId => {
            const r = results.get(adId)!;
            return r.success || !!(r.error);
          });
          const elapsed = Date.now() - waitStart;

          if (hasSuccess && allHaveResult) {
            dbg(`⏳ 提前收敛: hasSuccess=${hasSuccess}, allDone=${allHaveResult}  (poll=${pollCount}, +${elapsed}ms)`);
            resolveWait();
          } else if (Date.now() > deadline) {
            dbg(`⏳ 超时收敛: deadline 到达  (poll=${pollCount}, +${elapsed}ms)`);
            resolveWait();
          } else if (pollCount % 20 === 0) {
            // 每 ~1s 打一次进度
            const loaded = slotIds.filter(id => {
              const r = results.get(id)!; return r.success || !!r.error;
            }).length;
            dbg(`⏳ 等待中... ${loaded}/${slotIds.length}  已成功=${hasSuccess}  (poll=${pollCount})`);
          } else {
            setTimeout(checkDone, 50);
          }
        };
        checkDone();
      });

      await waitForBidding;
      dbg(`✅ 竞价收敛完成  +${Date.now() - waitStart}ms`);

      // ---------- 收敛后立即打印完整快照 ----------
      dbg('📊 ======== 竞价收敛快照 ========');
      for (const adId of slotIds) {
        const r = results.get(adId)!;
        if (r.success) {
          dbg(`   ✅ ${adId}  eCPM=${r.ecpm}分  (+${r.timestamp! - ADLOAD_START}ms)`);
        } else if (r.error) {
          dbg(`   ❌ ${adId}  失败: ${r.error}`);
        } else {
          dbg(`   ⏸️ ${adId}  无回调（超时未填）`);
        }
      }

      // ---------- 4. 比价 ----------
      dbg('── Step 4/7: 比价 ──');
      const successes = Array.from(results.values()).filter(r => r.success && r.ecpm > 0);
      dbg(`📈 有有效出价的 slot: ${successes.length}/${slotIds.length}`);

      if (successes.length === 0) {
        dbgWarn('❌ 全部失败或 eCPM=0，无广告可展示');
        finishSession();

        dbg('📉 竞败回传 NO_AD 给所有 slot');
        for (const r of Array.from(results.values())) {
          try {
            await GDTAd.sendLossNotification({
              adId: r.adId, winPrice: 0, lossReason: 2, adnId: '4'
            });
            dbg(`   ✅ loss[${r.adId}] lossReason=NO_AD(2)`);
          } catch (e: any) {
            dbgWarn(`   ⚠️ loss回传失败[${r.adId}]:`, e?.message || e);
          }
        }

        cleanupAllListeners();
        dbg(`🏁 showAd 失败总耗时: ${Date.now() - sessStart}ms`);
        reject(new Error('暂无合适广告'));
        return;
      }

      // 排序
      successes.sort((a, b) => b.ecpm - a.ecpm);
      const winner = successes[0];
      const secondPlace = successes[1];
      const highestLossPrice = secondPlace ? secondPlace.ecpm : 0;

      dbg('🏆 比价结果:');
      successes.forEach((r, i) => {
        const medal = i === 0 ? '🥇' : i === 1 ? '🥈' : i === 2 ? '🥉' : '  ';
        dbg(`   ${medal} #${i + 1} ${r.adId}  eCPM=${r.ecpm}分  ${i === 0 ? '← 竞胜' : ''}`);
      });
      dbg(`   winner=${winner.adId}(${winner.ecpm}分)  highestLossPrice=${highestLossPrice}  (second=${secondPlace?.adId ?? 'none'})`);

      // ---------- 5. 竞胜回传 ----------
      dbg('── Step 5/7: sendWinNotification ──');
      try {
        dbg(`👉 sendWinNotification adId=${winner.adId}  winPrice=${winner.ecpm}  highestLossPrice=${highestLossPrice}`);
        await GDTAd.sendWinNotification({
          adId: winner.adId, winPrice: winner.ecpm, highestLossPrice
        });
        dbg('✅ sendWinNotification 成功');
      } catch (e: any) {
        dbgError('❌ sendWinNotification 失败（不影响展示）:', e?.message || e);
      }

      // ---------- 6. 竞败回传 ----------
      dbg('── Step 6/7: sendLossNotification（失败者） ──');
      const losers = Array.from(results.values()).filter(r => r.adId !== winner.adId);

      for (const loser of losers) {
        try {
          let reason: number;
          let reasonName: string;

          if (loser.success && loser.ecpm > 0) {
            reason = 1; reasonName = 'LOW_PRICE';
          } else {
            reason = 2; reasonName = 'NO_AD';
          }

          dbg(`📉 loss[${loser.adId}] reason=${reason}(${reasonName})  myBid=${loser.ecpm || '—'}  winner=${winner.ecpm}`);
          await GDTAd.sendLossNotification({
            adId: loser.adId, winPrice: winner.ecpm, lossReason: reason, adnId: '4'
          });
          dbg(`   ✅ loss[${loser.adId}] 已上报`);
        } catch (e: any) {
          dbgWarn(`   ⚠️ loss[${loser.adId}] 回传失败（忽略）:`, e?.message || e);
        }
      }

      // ---------- 7. 展示 ----------
      dbg('── Step 7/7: showRewardVideoAd ──');
      finishSession();

      cleanupAllListeners();
      dbg('🧹 竞价阶段监听器已清理，注册展示阶段监听器');

      let rewardResolved = false;
      let rewardEcpm = winner.ecpm;
      const showStart = Date.now();

      registerListener('onReward', (payload: any) => {
        if (rewardResolved) { dbgWarn('⚠️ onReward 收到但已 resolved，忽略'); return; }
        rewardResolved = true;
        rewardEcpm = Number(payload.ecpm) || rewardEcpm;
        dbg(`🎉 onReward +${Date.now() - showStart}ms  ecpm=${rewardEcpm}  payload=${JSON.stringify(payload)}`);
        cleanupAllListeners();
        dbg(`🏁 session ${sessId} SUCCESS  总耗时=${Date.now() - sessStart}ms`);
        resolve({ ecpm: rewardEcpm, slotId: winner.adId });
      });

      registerListener('onADClose', () => {
        dbg(`🚪 onADClose +${Date.now() - showStart}ms  rewardResolved=${rewardResolved}  (等 500ms 兜底)`);
        setTimeout(() => {
          if (!rewardResolved) {
            rewardResolved = true;
            dbg(`🪄 onADClose 兜底: 未收到 onReward，按有效处理  ecpm=${rewardEcpm}  总耗时=${Date.now() - sessStart}ms`);
            cleanupAllListeners();
            resolve({ ecpm: rewardEcpm, slotId: winner.adId });
          }
        }, 500);
      });

      registerListener('onError', (payload: any) => {
        if (rewardResolved) return;
        rewardResolved = true;
        dbgError(`❌ 展示阶段 onError +${Date.now() - showStart}ms  payload=`, JSON.stringify(payload));
        cleanupAllListeners();
        reject(new Error('广告展示失败: ' + (payload?.error || '未知')));
      });

      registerListener('onADShow', () => {
        dbg(`📺 onADShow +${Date.now() - showStart}ms — 广告页面已打开`);
      });
      registerListener('onADExpose', () => {
        dbg(`👁️ onADExpose +${Date.now() - showStart}ms — 广告曝光`);
      });
      registerListener('onADClick', () => {
        dbg(`👆 onADClick +${Date.now() - showStart}ms — 用户点击`);
      });
      registerListener('onVideoCached', (payload: any) => {
        dbg(`📦 onVideoCached +${Date.now() - showStart}ms  adId=${payload?.adId}`);
      });
      registerListener('onVideoComplete', () => {
        dbg(`✅ onVideoComplete +${Date.now() - showStart}ms — 视频播放完毕`);
      });

      dbg(`👉 showRewardVideoAd adId=${winner.adId}...`);
      try {
        await GDTAd.showRewardVideoAd({ adId: winner.adId });
        dbg('✅ showRewardVideoAd 调用成功（Java 层已触发 showAD()）');
      } catch (e: any) {
        dbgError('❌ showRewardVideoAd 调用失败:', e?.message || e);
        rewardResolved = true;
        cleanupAllListeners();
        reject(new Error('广告展示失败: ' + (e?.message || e)));
      }
    });
  };

  // 进度（详细版：逐 slot 耗时）
  const logProgress = (results: Map<string, SlotResult>, slotIds: string[], baseTime: number) => {
    const done = slotIds.filter(id => {
      const r = results.get(id)!; return r.success || !!r.error;
    });
    const pending = slotIds.filter(id => {
      const r = results.get(id)!; return !r.success && !r.error;
    });
    dbg(`📈 进度 ${done.length}/${slotIds.length}  pending=[${pending.join(',')}]  已用时=${Date.now() - baseTime}ms`);
  };

  onMounted(() => {
    dbg('🔧 onMounted → initializeAdSdk()');
    initializeAdSdk();
  });
  onUnmounted(() => {
    dbg('🔧 onUnmounted → cleanupAllListeners()');
    cleanupAllListeners();
  });

  return {
    showRewardVideo: showAd,
    initializeAdSdk
  };
}
