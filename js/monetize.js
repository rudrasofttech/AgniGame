// =====================================================================
// Agni monetization: H5 Games Ads (AdSense Ad Placement API) between
// levels, and a one-time "Remove ads" purchase through Google Play
// Billing in the Google Play (Trusted Web Activity) version.
//
//   Website            -> ads between levels
//   Google Play app    -> ads between levels, "Remove ads" purchase
//   Microsoft Store    -> no ads (AdSense isn't allowed in desktop apps)
// =====================================================================

var AGNI_ADS = {
    // Your AdSense publisher ID, e.g. 'ca-pub-1234567890123456'.
    // While this is empty, no ad code is loaded at all.
    client: 'ca-pub-5423074575740993',
    // Test mode shows Google's test ads. Set to false once H5 Games Ads
    // has been approved for your account and you are ready to release.
    testMode: true
};

var AGNI_BILLING = {
    // Product ID of the one-time in-app product created in Play Console
    // (Monetize > Products > In-app products). Price it at $2 there.
    productId: 'remove_ads',
    // Server page that verifies + acknowledges purchases with Google.
    verifyUrl: 'api/purchase.ashx'
};

(function () {
    // ---------- small storage helpers ----------
    function get(k) { try { return localStorage.getItem(k); } catch (e) { return null; } }
    function set(k, v) { try { localStorage.setItem(k, v); } catch (e) { } }
    function del(k) { try { localStorage.removeItem(k); } catch (e) { } }

    // ---------- where was the app installed from? ----------
    // Each store tells the page where it was launched from; remember it.
    var ref = document.referrer || '';
    if (ref === 'app-info://platform/microsoft-store') set('installSource', 'microsoft');
    else if (ref.indexOf('android-app://') === 0) set('installSource', 'play');

    function adsRemoved() { return get('adsRemoved') === '1'; }

    function adsAllowed() {
        return !!AGNI_ADS.client && get('installSource') !== 'microsoft' && !adsRemoved();
    }

    // ---------- load the Ad Placement API ----------
    window.adsbygoogle = window.adsbygoogle || [];
    window.adBreak = window.adConfig = function (o) { window.adsbygoogle.push(o); };

    if (adsAllowed()) {
        var s = document.createElement('script');
        s.async = true;
        s.crossOrigin = 'anonymous';
        s.src = 'https://pagead2.googlesyndication.com/pagead/js/adsbygoogle.js?client=' +
            encodeURIComponent(AGNI_ADS.client);
        s.setAttribute('data-ad-client', AGNI_ADS.client);
        if (AGNI_ADS.testMode) s.setAttribute('data-adbreak-test', 'on');
        document.head.appendChild(s);
        adConfig({ preloadAdBreaks: 'on', sound: 'on' });
    }

    // ---------- ad between levels ----------
    // Call from the click handler of the button that ends a level.
    // `done` always runs exactly once: after the ad, straight away if no
    // ad is shown, or after a short wait if the ad code couldn't load
    // (e.g. offline).
    var breakPending = false;
    window.agniLevelBreak = function (done) {
        if (breakPending) return;            // ignore double clicks
        if (!adsAllowed()) { done(); return; }

        breakPending = true;
        var finished = false, adStarted = false, wasMuted = false;
        function finish() {
            if (finished) return;
            finished = true;
            breakPending = false;
            done();
        }
        // If the ad code never answers (offline, blocked), carry on.
        var fallback = setTimeout(function () { if (!adStarted) finish(); }, 2500);

        adBreak({
            type: 'next',
            name: 'level-complete',
            beforeAd: function () {
                adStarted = true;
                clearTimeout(fallback);
                if (window.game && game.sound) { wasMuted = game.sound.mute; game.sound.mute = true; }
            },
            afterAd: function () {
                if (window.game && game.sound) game.sound.mute = wasMuted;
            },
            adBreakDone: function () {
                clearTimeout(fallback);
                finish();
            }
        });
    };

    // =================================================================
    // Google Play Billing: "Remove ads"
    // Only available inside the Google Play app (Trusted Web Activity).
    // =================================================================
    var billing = { service: null, price: '', ready: false, busy: false, listeners: [] };
    window.agniBilling = billing;

    function notify() {
        billing.listeners.forEach(function (fn) { try { fn(); } catch (e) { } });
    }

    billing.onChange = function (fn) { billing.listeners.push(fn); };

    billing.canBuy = function () {
        return billing.ready && !!billing.service && !adsRemoved() && get('installSource') !== 'microsoft';
    };

    // Ask our server to check the purchase with Google and acknowledge it.
    // Unacknowledged purchases are refunded by Google after 3 days.
    function verifyOnServer(token) {
        return fetch(AGNI_BILLING.verifyUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ productId: AGNI_BILLING.productId, purchaseToken: token })
        }).then(function (r) { return r.json(); })
          .then(function (j) { return !!(j && j.ok); })
          .catch(function () { return false; });
    }

    function setRemoved(on) {
        if (on) set('adsRemoved', '1'); else del('adsRemoved');
        notify();
    }

    function initBilling() {
        if (!('getDigitalGoodsService' in window) || !window.PaymentRequest) return;
        window.getDigitalGoodsService('https://play.google.com/billing').then(function (service) {
            if (!service) return;
            billing.service = service;

            // Price as shown in the player's own currency.
            service.getDetails([AGNI_BILLING.productId]).then(function (details) {
                var d = details && details[0];
                if (d && d.price) {
                    try {
                        billing.price = new Intl.NumberFormat(navigator.language,
                            { style: 'currency', currency: d.price.currency }).format(Number(d.price.value));
                    } catch (e) { billing.price = d.price.value + ' ' + d.price.currency; }
                }
                billing.ready = true;
                notify();
            }).catch(function () { billing.ready = true; notify(); });

            // Restore an earlier purchase (new phone, reinstall) and make
            // sure every purchase has been acknowledged.
            service.listPurchases().then(function (purchases) {
                var owned = (purchases || []).filter(function (p) { return p.itemId === AGNI_BILLING.productId; });
                if (owned.length) {
                    setRemoved(true);
                    owned.forEach(function (p) { verifyOnServer(p.purchaseToken); });
                } else if (adsRemoved()) {
                    setRemoved(false);   // purchase was refunded
                }
            }).catch(function () { });
        }).catch(function () { /* Play Billing not available here */ });
    }

    // Starts the Google Play purchase sheet. Must be called from a click.
    billing.buy = function (onFinished) {
        onFinished = onFinished || function () { };
        if (!billing.canBuy() || billing.busy) { onFinished(false); return; }
        billing.busy = true;

        var request;
        try {
            request = new PaymentRequest(
                [{ supportedMethods: 'https://play.google.com/billing', data: { sku: AGNI_BILLING.productId } }],
                // Required by the Payment Request API but ignored by Google Play.
                { total: { label: 'Total', amount: { currency: 'USD', value: '0' } } });
        } catch (e) { billing.busy = false; onFinished(false); return; }

        request.show().then(function (response) {
            var token = response.details && response.details.purchaseToken;
            // The purchase belongs to the player as soon as Play says so,
            // even if our server is briefly unreachable (it is retried on
            // the next launch via listPurchases).
            setRemoved(true);
            return verifyOnServer(token).then(function (ok) {
                return response.complete(ok ? 'success' : 'unknown');
            }).then(function () { billing.busy = false; onFinished(true); });
        }).catch(function () {
            // Player closed the sheet or the payment failed.
            billing.busy = false;
            onFinished(false);
        });
    };

    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', initBilling);
    else initBilling();
})();

// ---------------------------------------------------------------------
// "Remove ads" button on the level-select screen (Google Play app only).
// Called from stageOptionState.create in gl.js.
// ---------------------------------------------------------------------
function addRemoveAdsButton(state) {
    var billing = window.agniBilling;
    if (!billing) return;

    function draw() {
        if (game.state.getCurrentState() !== state || state.removeAdsBtn) return;
        if (!billing.canBuy()) return;

        var y = 686;
        var btn = game.add.text(0, y, 'Remove Ads', {
            font: '34px armalite', fill: scenery.mouseOverTextColor,
            stroke: '#000000', strokeThickness: 6
        });
        // The stencil font has no currency symbols, so the price uses Arial.
        var price = game.add.text(0, y, billing.price || '', {
            font: 'bold 30px Arial', fill: scenery.mouseOverTextColor,
            stroke: '#000000', strokeThickness: 6
        });
        btn.anchor.set(0, 0.5);
        price.anchor.set(0, 0.5);
        var gap = billing.price ? 14 : 0;
        btn.x = game.world.centerX - (btn.width + gap + price.width) / 2;
        price.x = btn.x + btn.width + gap;

        var idle = true;
        function setColor(c) { btn.fill = c; price.fill = c; }
        [btn, price].forEach(function (t) {
            t.inputEnabled = true;
            t.input.useHandCursor = true;
            t.events.onInputOver.add(function () { if (idle) setColor('#ffffff'); });
            t.events.onInputOut.add(function () { setColor(scenery.mouseOverTextColor); });
            t.events.onInputDown.add(onClick);
        });

        function center(text) {
            price.visible = false;
            btn.setText(text);
            btn.x = game.world.centerX - btn.width / 2;
        }

        function onClick() {
            if (billing.busy || !idle) return;
            idle = false;
            if (typeof startClickSound === 'function') startClickSound();
            center('Please wait\u2026');
            billing.buy(function (bought) {
                if (!btn.game) return;
                if (bought) {
                    center('Ads removed. Thank you!');
                    btn.inputEnabled = false; price.inputEnabled = false;
                    game.time.events.add(Phaser.Timer.SECOND * 3, function () {
                        if (btn.game) game.add.tween(btn).to({ alpha: 0 }, 600, Phaser.Easing.Linear.None, true);
                    });
                } else {
                    idle = true;
                    btn.setText('Remove Ads');
                    price.visible = true;
                    btn.x = game.world.centerX - (btn.width + gap + price.width) / 2;
                    price.x = btn.x + btn.width + gap;
                }
            });
        }
        state.removeAdsBtn = btn;
    }

    state.removeAdsBtn = null;
    draw();
    // Billing may finish starting up after this screen is shown.
    if (!state.removeAdsBtn && !state._removeAdsListening) {
        state._removeAdsListening = true;
        billing.onChange(function () { draw(); });
    }
}
