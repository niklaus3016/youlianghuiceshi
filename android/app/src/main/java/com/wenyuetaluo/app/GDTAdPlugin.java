package com.wenyuetaluo.app;

import android.app.Activity;
import android.util.Log;

import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import com.qq.e.ads.rewardvideo.RewardVideoAD;
import com.qq.e.ads.rewardvideo.RewardVideoADListener;
import com.qq.e.ads.rewardvideo.ServerSideVerificationOptions;
import com.qq.e.comm.constants.BiddingLossReason;
import com.qq.e.comm.listeners.NegativeFeedbackListener;
import com.qq.e.comm.pi.IBidding;
import com.qq.e.comm.pi.IReward;
import com.qq.e.comm.util.AdError;

import java.util.HashMap;
import java.util.Locale;
import java.util.Map;

@CapacitorPlugin(name = "GDTAd")
public class GDTAdPlugin extends Plugin {

    private static final String TAG = "[BIDDING] GDTAd";

    // 并发竞价模式：同时管理多个 RewardVideoAD 实例
    private final Map<String, RewardVideoAD> mAdMap = new HashMap<>();
    private final Map<String, RewardVideoADListener> mListenerMap = new HashMap<>();

    private PluginCall pendingShowCall;
    private String mCurrentShowAdId = null;
    private boolean isRewardGiven = false;
    private String mCurrentRewardAdId = null;

    private final android.os.Handler handler = new android.os.Handler(android.os.Looper.getMainLooper());

    // ========== 加载广告 ==========
    @PluginMethod
    public void loadRewardVideoAd(PluginCall call) {
        String posId = call.getString("adId");
        Number bidFloor = call.getNumber("bidFloor");

        if (posId == null || posId.isEmpty()) {
            call.reject("广告位ID不能为空");
            return;
        }

        int floor = (bidFloor != null) ? bidFloor.intValue() : 0;
        Log.d(TAG, ">>> loadRewardVideoAd adId=" + posId + ", bidFloor=" + floor + " 分");

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity 为空");
            return;
        }

        activity.runOnUiThread(() -> {
            try {
                // 清理旧实例（如果有）
                cleanupAd(posId);

                // 创建监听器并保存为成员变量，防止被GC回收
                RewardVideoADListener listener = new RewardVideoADListener() {
                    @Override
                    public void onADLoad() {
                        Log.d(TAG, "[" + posId + "] onADLoad — 加载成功");

                        try {
                            RewardVideoAD ad = mAdMap.get(posId);
                            if (ad == null) return;

                            // 获取 SDK 真实出价（客户端竞价核心！）
                            double realEcpm = ad.getECPM();
                            String ecpmLevel = ad.getECPMLevel();
                            Log.d(TAG, "[" + posId + "] SDK真实出价 eCPM=" + realEcpm + ", eCPMLevel=" + ecpmLevel);

                            // 传给前端：带 adId + 真实 eCPM
                            JSObject payload = new JSObject();
                            payload.put("adId", posId);
                            payload.put("ecpm", realEcpm);
                            payload.put("ecpmLevel", ecpmLevel);

                            Map<String, Object> extraInfo = ad.getExtraInfo();
                            if (extraInfo != null) {
                                payload.put("mp", String.valueOf(extraInfo.get("mp")));
                                payload.put("requestId", String.valueOf(extraInfo.get("request_id")));
                            }

                            notifyListeners("onADLoad", payload);
                        } catch (Exception e) {
                            Log.w(TAG, "[" + posId + "] 获取真实eCPM失败: " + e.getMessage());
                            JSObject payload = new JSObject();
                            payload.put("adId", posId);
                            payload.put("ecpm", 0);
                            payload.put("ecpmLevel", "");
                            notifyListeners("onADLoad", payload);
                        }
                    }

                    @Override
                    public void onVideoCached() {
                        Log.d(TAG, "[" + posId + "] onVideoCached — 视频缓存成功");
                        JSObject payload = new JSObject();
                        payload.put("adId", posId);
                        notifyListeners("onVideoCached", payload);
                    }

                    @Override
                    public void onADShow() {
                        Log.d(TAG, "[" + posId + "] onADShow — 广告展示");
                        JSObject payload = new JSObject();
                        payload.put("adId", posId);
                        notifyListeners("onADShow", payload);
                    }

                    @Override
                    public void onADExpose() {
                        Log.d(TAG, "[" + posId + "] onADExpose — 广告曝光");
                        JSObject payload = new JSObject();
                        payload.put("adId", posId);
                        notifyListeners("onADExpose", payload);
                    }

                    @Override
                    public void onReward(Map<String, Object> map) {
                        Log.i(TAG, "[" + posId + "] onReward — 触发奖励: " + map);

                        // 只有当前正在 show 的广告位才处理奖励
                        if (!posId.equals(mCurrentShowAdId)) {
                            Log.d(TAG, "[" + posId + "] onReward 忽略（不是当前展示的广告位）");
                            return;
                        }

                        isRewardGiven = true;
                        mCurrentRewardAdId = posId;

                        JSObject result = new JSObject();
                        result.put("rewardVerify", true);
                        result.put("adId", posId);
                        result.put("rewardSource", "onReward");

                        if (map != null && map.containsKey(ServerSideVerificationOptions.TRANS_ID)) {
                            result.put("transid", map.get(ServerSideVerificationOptions.TRANS_ID));
                        }
                        if (map != null && map.containsKey(IReward.DEV_EXT)) {
                            result.put("devExt", map.get(IReward.DEV_EXT));
                        }

                        // 返回 SDK 真实 eCPM
                        try {
                            RewardVideoAD ad = mAdMap.get(posId);
                            if (ad != null) {
                                result.put("ecpm", ad.getECPM());
                                result.put("ecpmLevel", ad.getECPMLevel());
                            }
                        } catch (Exception ignored) {}

                        notifyListeners("onReward", result);

                        if (pendingShowCall != null) {
                            Log.d(TAG, "resolve pendingShowCall (奖励成功)");
                            pendingShowCall.resolve(result);
                            pendingShowCall = null;
                        }
                    }

                    @Override
                    public void onADClick() {
                        Log.d(TAG, "[" + posId + "] onADClick — 广告点击");
                        JSObject payload = new JSObject();
                        payload.put("adId", posId);
                        notifyListeners("onADClick", payload);
                    }

                    @Override
                    public void onVideoComplete() {
                        Log.d(TAG, "[" + posId + "] onVideoComplete — 视频播放完成");

                        if (!posId.equals(mCurrentShowAdId)) return;

                        // 兜底：如果 onReward 没触发但视频看完了，且有有效 eCPM，也发奖励
                        if (!isRewardGiven) {
                            try {
                                RewardVideoAD ad = mAdMap.get(posId);
                                if (ad != null && ad.getECPM() > 0) {
                                    Log.d(TAG, "[" + posId + "] 兜底发奖：onVideoComplete + eCPM有效");
                                    isRewardGiven = true;

                                    JSObject result = new JSObject();
                                    result.put("rewardVerify", true);
                                    result.put("adId", posId);
                                    result.put("rewardSource", "onVideoComplete");
                                    result.put("ecpm", ad.getECPM());
                                    result.put("ecpmLevel", ad.getECPMLevel());

                                    notifyListeners("onReward", result);

                                    if (pendingShowCall != null) {
                                        pendingShowCall.resolve(result);
                                        pendingShowCall = null;
                                    }
                                }
                            } catch (Exception ignored) {}
                        }

                        JSObject payload = new JSObject();
                        payload.put("adId", posId);
                        notifyListeners("onVideoComplete", payload);
                    }

                    @Override
                    public void onADClose() {
                        Log.d(TAG, "[" + posId + "] onADClose — 广告关闭, isRewardGiven=" + isRewardGiven);

                        JSObject payload = new JSObject();
                        payload.put("adId", posId);
                        notifyListeners("onADClose", payload);

                        // 只有当前展示的广告位才需要处理 pendingShowCall
                        if (!posId.equals(mCurrentShowAdId)) return;

                        // 延迟处理，给 onReward/onVideoComplete 足够时间先执行
                        handler.postDelayed(() -> {
                            if (pendingShowCall != null) {
                                if (isRewardGiven) {
                                    Log.d(TAG, "onADClose delayed: 奖励已发放");
                                } else {
                                    Log.d(TAG, "onADClose delayed: 未获得奖励，判定失败");
                                    JSObject result = new JSObject();
                                    result.put("rewardVerify", false);
                                    result.put("adId", posId);
                                    result.put("ecpm", 0);
                                    pendingShowCall.resolve(result);
                                    pendingShowCall = null;
                                }
                            }
                            // 重置当前广告位标记
                            if (posId.equals(mCurrentShowAdId)) {
                                mCurrentShowAdId = null;
                            }
                        }, 500);
                    }

                    @Override
                    public void onError(AdError adError) {
                        String msg = String.format(Locale.getDefault(),
                                "onError, code=%d, msg=%s",
                                adError.getErrorCode(), adError.getErrorMsg());
                        Log.e(TAG, "[" + posId + "] " + msg);

                        // 有错误的广告位也做竞败回传（NO_AD 原因）
                        try {
                            RewardVideoAD ad = mAdMap.get(posId);
                            if (ad instanceof IBidding) {
                                // 这个广告位没加载成功，等前端知道后可以决定是否上报
                                // 这里只需要通知前端 error
                            }
                        } catch (Exception ignored) {}

                        JSObject errorObj = new JSObject();
                        errorObj.put("adId", posId);
                        errorObj.put("error", adError.getErrorMsg());
                        errorObj.put("errorCode", adError.getErrorCode());
                        notifyListeners("onError", errorObj);

                        // 如果是当前正在展示的广告位出错
                        if (posId.equals(mCurrentShowAdId) && pendingShowCall != null) {
                            pendingShowCall.reject(msg);
                            pendingShowCall = null;
                        }
                    }
                };

                // 保存 listener 引用
                mListenerMap.put(posId, listener);

                // 创建 RewardVideoAD（有声播放）
                RewardVideoAD ad = new RewardVideoAD(activity, posId, listener, true);
                mAdMap.put(posId, ad);

                // 设置负面反馈监听器
                ad.setNegativeFeedbackListener(new NegativeFeedbackListener() {
                    @Override
                    public void onComplainSuccess() {
                        Log.i(TAG, "[" + posId + "] 用户反馈成功");
                    }
                });

                // 设置服务端验证选项
                ServerSideVerificationOptions options = new ServerSideVerificationOptions.Builder()
                        .setCustomData("APP's custom data")
                        .setUserId("APP's user id for server verify")
                        .build();
                ad.setServerSideVerificationOptions(options);

                // 设竞价底价（loadAD 之前调，确保本次竞价就生效）
                if (floor > 0) {
                    ad.setBidECPM(floor);
                    Log.d(TAG, "[" + posId + "] ✅ setBidECPM(" + floor + ") 已设置底价");
                } else {
                    Log.d(TAG, "[" + posId + "] bidFloor=0，不设底价（接收所有出价）");
                }

                // 加载广告
                ad.loadAD();
                Log.d(TAG, "[" + posId + "] loadAD() 已调用");
                call.resolve();

            } catch (Exception e) {
                Log.e(TAG, "加载广告异常: " + e.getMessage(), e);
                call.reject("加载广告异常: " + e.getMessage());
            }
        });
    }

    // ========== 竞胜回传 ==========
    @PluginMethod
    public void sendWinNotification(PluginCall call) {
        String posId = call.getString("adId");
        Number winPrice = call.getNumber("winPrice");
        Number highestLossPrice = call.getNumber("highestLossPrice");

        if (posId == null || winPrice == null || highestLossPrice == null) {
            call.reject("参数不完整：adId, winPrice, highestLossPrice 必填");
            return;
        }

        Log.d(TAG, ">>> sendWinNotification adId=" + posId + ", winPrice=" + winPrice + ", highestLossPrice=" + highestLossPrice);

        try {
            RewardVideoAD ad = mAdMap.get(posId);
            if (ad == null) {
                call.reject("广告位 " + posId + " 未加载");
                return;
            }

            // RewardVideoAD 实现了 IBidding 接口
            IBidding bidding = (IBidding) ad;
            Map<String, Object> params = new HashMap<>();
            params.put(IBidding.EXPECT_COST_PRICE, winPrice.intValue());
            params.put(IBidding.HIGHEST_LOSS_PRICE, highestLossPrice.intValue());
            bidding.sendWinNotification(params);

            Log.d(TAG, "[" + posId + "] ✅ 竞胜回传成功");
            call.resolve();
        } catch (Exception e) {
            Log.e(TAG, "[" + posId + "] 竞胜回传异常: " + e.getMessage(), e);
            call.reject("竞胜回传失败: " + e.getMessage());
        }
    }

    // ========== 竞败回传 ==========
    @PluginMethod
    public void sendLossNotification(PluginCall call) {
        String posId = call.getString("adId");
        Number winPrice = call.getNumber("winPrice");
        Number lossReason = call.getNumber("lossReason");
        String adnId = call.getString("adnId");

        if (posId == null || winPrice == null || lossReason == null || adnId == null) {
            call.reject("参数不完整：adId, winPrice, lossReason, adnId 必填");
            return;
        }

        Log.d(TAG, ">>> sendLossNotification adId=" + posId + ", winPrice=" + winPrice + ", lossReason=" + lossReason + ", adnId=" + adnId);

        try {
            RewardVideoAD ad = mAdMap.get(posId);
            if (ad == null) {
                Log.w(TAG, "[" + posId + "] 竞败回传跳过：广告实例不存在（可能未加载或已清理）");
                call.resolve(); // 竞败回传失败不应阻塞
                return;
            }

            IBidding bidding = (IBidding) ad;
            Map<String, Object> params = new HashMap<>();
            params.put(IBidding.WIN_PRICE, winPrice.intValue());
            params.put(IBidding.LOSS_REASON, lossReason.intValue());
            params.put(IBidding.ADN_ID, adnId);
            bidding.sendLossNotification(params);

            Log.d(TAG, "[" + posId + "] ✅ 竞败回传成功");
            call.resolve();
        } catch (Exception e) {
            Log.w(TAG, "[" + posId + "] 竞败回传异常（不影响主流程）: " + e.getMessage());
            call.resolve(); // 竞败回传失败不应阻塞
        }
    }

    // ========== 展示指定广告位 ==========
    @PluginMethod
    public void showRewardVideoAd(PluginCall call) {
        String posId = call.getString("adId");
        if (posId == null || posId.isEmpty()) {
            call.reject("广告位ID不能为空");
            return;
        }

        Log.d(TAG, ">>> showRewardVideoAd adId=" + posId);

        RewardVideoAD ad = mAdMap.get(posId);
        if (ad == null) {
            Log.e(TAG, "广告位 " + posId + " 未加载");
            call.reject("广告未加载: " + posId);
            return;
        }

        boolean isValid = ad.isValid();
        boolean hasShown = ad.hasShown();
        Log.d(TAG, "[" + posId + "] 广告状态: isValid=" + isValid + ", hasShown=" + hasShown);

        if (!isValid) {
            call.reject("广告无效 (isValid=false)");
            return;
        }
        if (hasShown) {
            call.reject("广告已展示过");
            return;
        }

        mCurrentShowAdId = posId;
        isRewardGiven = false;

        Activity activity = getActivity();
        if (activity == null) {
            call.reject("Activity 为空");
            return;
        }

        activity.runOnUiThread(() -> {
            try {
                Log.d(TAG, "[" + posId + "] showAD() 调用中...");
                pendingShowCall = call;
                ad.showAD();
                Log.d(TAG, "[" + posId + "] ✅ showAD() 调用成功");
            } catch (Exception e) {
                Log.e(TAG, "展示广告异常: " + e.getMessage(), e);
                pendingShowCall = null;
                mCurrentShowAdId = null;
                call.reject("展示广告异常: " + e.getMessage());
            }
        });
    }

    // ========== 检查指定广告位是否就绪 ==========
    @PluginMethod
    public void isReady(PluginCall call) {
        String posId = call.getString("adId");
        JSObject result = new JSObject();

        if (posId != null && mAdMap.containsKey(posId)) {
            RewardVideoAD ad = mAdMap.get(posId);
            boolean ready = ad != null && ad.isValid() && !ad.hasShown();
            result.put("ready", ready);
            result.put("adId", posId);
        } else {
            result.put("ready", false);
            result.put("adId", posId);
        }
        call.resolve(result);
    }

    // ========== 清理单个广告位实例 ==========
    private void cleanupAd(String posId) {
        try {
            RewardVideoAD oldAd = mAdMap.remove(posId);
            if (oldAd != null) {
                Log.d(TAG, "清理旧实例: " + posId);
            }
            mListenerMap.remove(posId);
        } catch (Exception e) {
            Log.w(TAG, "清理广告实例失败: " + posId + ", " + e.getMessage());
        }
    }

    // ========== 清理所有广告实例 ==========
    @PluginMethod
    public void clearAllAds(PluginCall call) {
        for (String posId : new HashMap<>(mAdMap).keySet()) {
            cleanupAd(posId);
        }
        mCurrentShowAdId = null;
        mCurrentRewardAdId = null;
        isRewardGiven = false;
        Log.d(TAG, "已清理所有广告实例");
        call.resolve();
    }
}
