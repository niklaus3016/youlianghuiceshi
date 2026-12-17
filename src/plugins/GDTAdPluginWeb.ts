import { WebPlugin } from '@capacitor/core';
import type { GDTAdPlugin } from './GDTAdPlugin';

export class GDTAdPluginWeb extends WebPlugin {
  async loadRewardVideoAd(_options: { adId: string }): Promise<void> {
    console.log('Web 环境不支持优量汇原生广告');
  }

  async showRewardVideoAd(_options: { adId: string }): Promise<void> {
    console.log('Web 环境不支持优量汇原生广告');
  }

  async isReady(_options?: { adId?: string }): Promise<{ ready: boolean; adId?: string }> {
    return { ready: false };
  }

  async sendWinNotification(_options: { adId: string; winPrice: number; highestLossPrice: number }): Promise<void> {
    /* Web stub */
  }

  async sendLossNotification(_options: { adId: string; winPrice: number; lossReason: number; adnId: string }): Promise<void> {
    /* Web stub */
  }

  async clearAllAds(): Promise<void> {
    /* Web stub */
  }

  async addListener(_eventName: string, _listenerFunc: (data: any) => void): Promise<any> {
    return Promise.resolve();
  }
}
