import { registerPlugin, PluginListenerHandle } from '@capacitor/core';

export interface GDTAdPlugin {
  /** 加载激励视频广告，bidFloor 为竞价底价（分），0 表示不设底价 */
  loadRewardVideoAd(options: { adId: string; bidFloor?: number }): Promise<void>;
  /** 展示指定广告位（需要先调用 sendWinNotification 如参与竞价） */
  showRewardVideoAd(options: { adId: string }): Promise<void>;
  /** 检查指定广告位是否就绪 */
  isReady(options: { adId?: string }): Promise<{ ready: boolean; adId?: string }>;
  /** C2S 竞胜回传 — 必须在 showRewardVideoAd 之前调用 */
  sendWinNotification(options: { adId: string; winPrice: number; highestLossPrice: number }): Promise<void>;
  /** C2S 竞败回传 */
  sendLossNotification(options: { adId: string; winPrice: number; lossReason: number; adnId: string }): Promise<void>;
  /** 清理所有广告实例（竞价前 / 会话结束后调用） */
  clearAllAds(): Promise<void>;
  /** 事件监听 */
  addListener(eventName: string, listenerFunc: (data: any) => void): Promise<PluginListenerHandle>;
  removeListener(eventName: string, listenerFunc: (data: any) => void): Promise<void>;
}

const GDTAd = registerPlugin<GDTAdPlugin>('GDTAd', {
  web: () => import('./GDTAdPluginWeb').then(m => new m.GDTAdPluginWeb() as any),
});

export default GDTAd;
