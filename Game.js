/**
 * Game.js - FloatBugFix + MobileLayout版
 *
 * 浮遊バグ修正:
 * [FL-1] animateMove の onfinish で style.transform='' を明示リセット
 *        → transform アニメ残留による位置ズレを防止
 * [FL-2] normalizeTableauPile / normalizeFlatPile で既存アニメを finish() してから
 *        style.transform='' をクリアする → normalizeBoardState が安全に呼べる
 * [FL-3] lockInteractions の normalizeBoardState 呼び出しを
 *        全アニメ終了後に行うよう安全化
 * [FL-4] _handleInputEnd の最後で dragState を完全リセット (originPileId=null)
 * [FL-5] startDrag 前に dragLayer 内の孤立カードを強制クリーンアップ
 * [FL-6] cancelMove 後に dragState をリセット
 * [FL-7] _tryAutoFoundation で dragState を直接使わず専用パスで処理
 * [FL-8] Card.setDragging(false) で style.position='' しない
 *        → position は animateMove / cancelMove 側で明示管理
 *
 * 前バージョンから引き継いだ修正 (A-I, 1-6) は変わらず維持
 */

class Game {
    constructor() {
        this.deck     = [];
        this.piles    = {};
        this.history  = [];

        this.isMobile       = document.body.classList.contains('mobile-mode');
        this.orientation    = document.body.dataset.orientation || 'landscape';
        this.handedness     = document.body.dataset.handedness || 'right';
        this.tableauOffsetY = this.isMobile
            ? (this.orientation === 'portrait' ? 14 : 16)
            : GAME_CONFIG.TABLEAU_OFFSET_Y;
        this.isBusy         = false;
        this._busyTimer     = null;

        this.dragState = {
            isDragging:   false,
            cards:        [],
            originPileId: null,
            offset:       { x: 0, y: 0 },
            startPos:     { x: 0, y: 0 }
        };

        this.score     = 0;
        this.moves     = 0;
        this.isDealing = false;

        // 山札タッチ制御
        this._stockTouchPending = false;
        this._stockTouchPos     = null;
        this._stockLastClickAt  = 0;
        this._stockCooldown     = 380;

        this.timerInterval     = null;
        this.secondsElapsed    = 0;
        this.lastClickTime     = 0;
        this.lastClickedCardId = null;

        this._audioCtx = null;
        this._autoFoundationTimer = null;

        // [FIX 2] リスナー参照を保持して destroy() で確実に解除
        this._boundListeners = {};

        this.ui = {
            score:           document.getElementById('score'),
            moves:           document.getElementById('moves'),
            timer:           document.getElementById('timer'),
            diffSelect:      document.getElementById('difficulty-select'),
            undoBtn:         document.getElementById('btn-undo'),
            hintBtn:         document.getElementById('btn-hint'),
            autoBtn:         document.getElementById('btn-auto'),
            dragLayer:       document.getElementById('drag-layer'),
            winScreen:       document.getElementById('win-screen'),
            winTime:         document.getElementById('win-time'),
            winScore:        document.getElementById('win-score'),
            winMoves:        document.getElementById('win-moves'),
            bestRecord:      document.getElementById('best-record'),
            scorePopupLayer: document.getElementById('score-popup-layer'),
            confettiCanvas:  document.getElementById('confetti-canvas'),
        };

        this.bindEvents();
        this.initGame();
    }

    // =========================================
    // 難易度ヘルパー
    // =========================================
    getDifficulty() { return this.ui.diffSelect ? this.ui.diffSelect.value : 'normal'; }
    getDrawCount()  { return this.getDifficulty() === 'hard' ? 3 : 1; }
    isHardMode()    { return this.getDifficulty() === 'hard'; }
    isEasyMode()    { return this.getDifficulty() === 'easy'; }
    isLeftHanded()  { return this.handedness === 'left'; }

    getPileCards(pileEl) {
        return Array.from(pileEl.children).filter(el => el.classList.contains('card'));
    }

    isValidTableauRun(cards) {
        if (!cards || cards.length === 0) return false;
        for (let i = 0; i < cards.length; i++) {
            if (!cards[i]?.isFaceUp) return false;
            if (i === 0) continue;
            const prev = cards[i - 1];
            const cur  = cards[i];
            if (prev.color === cur.color) return false;
            if (cur.rank !== prev.rank - 1) return false;
        }
        return true;
    }

    // =========================================
    // [FL-2] normalizeTableauPile: アニメ終了 + transform クリア
    // =========================================
    normalizeTableauPile(pileEl) {
        const cards = this.getPileCards(pileEl);
        cards.forEach((el, i) => {
            const card = this.getCardById(parseInt(el.dataset.id));
            if (!card) return;
            card.currentPileId = pileEl.id;
            card.element.classList.remove('dragging');
            // 既存アニメを即終了させてから transform をクリア
            el.getAnimations().forEach(a => a.finish());
            el.style.transform = '';
            el.style.position = 'absolute';
            el.style.left     = '0px';
            el.style.right    = '';
            el.style.width    = '';
            el.style.top      = `${i * this.tableauOffsetY}px`;
            el.style.zIndex   = 10 + i;
        });
    }

    // =========================================
    // [FL-2] normalizeFlatPile: アニメ終了 + transform クリア
    // =========================================
    normalizeFlatPile(pileEl) {
        const cards = this.getPileCards(pileEl);
        cards.forEach((el, i) => {
            const card = this.getCardById(parseInt(el.dataset.id));
            if (!card) return;
            card.currentPileId = pileEl.id;
            card.element.classList.remove('dragging');
            el.getAnimations().forEach(a => a.finish());
            el.style.transform = '';
            el.style.position = 'absolute';
            el.style.top      = '0px';
            el.style.left     = '0px';
            el.style.right    = '';
            el.style.width    = '';
            el.style.zIndex   = 10 + i;
        });
    }

    normalizeBoardState({ animateWaste = false } = {}) {
        document.querySelectorAll('.tableau').forEach(pile => this.normalizeTableauPile(pile));
        document.querySelectorAll('.foundation').forEach(pile => this.normalizeFlatPile(pile));
        ['stock', 'waste'].forEach(id => {
            const pile = document.getElementById(id);
            if (!pile) return;
            if (id === 'waste') this.updateWasteLayout(animateWaste);
            else this.normalizeFlatPile(pile);
        });
    }

    // =========================================
    // [FL-3] lockInteractions: normalizeBoardState を安全に呼ぶ
    // =========================================
    lockInteractions(duration = (GAME_CONFIG.ANIMATION_SPEED || 200) + 80) {
        this.isBusy = true;
        clearTimeout(this._busyTimer);
        this._busyTimer = setTimeout(() => {
            this.isBusy = false;
            // アニメーション中のカードには干渉しないよう normalizeBoardState で finish() 済み
            this.normalizeBoardState();
        }, duration);
    }

    // =========================================
    // 初期化
    // =========================================
    initGame() {
        this.ui.winScreen.classList.add('hidden');
        if (this.ui.bestRecord) this.ui.bestRecord.classList.add('hidden');
        this.ui.autoBtn.style.display = 'none';
        this.ui.hintBtn.disabled      = false;
        this.ui.undoBtn.style.display = this.isHardMode() ? 'none' : '';
        document.body.dataset.difficulty = this.getDifficulty();

        this.resetState();
        this.createDeck();
        this.dealCardsAnimated();
        this.startTimer();
        this.normalizeBoardState();
        this.updateUI();
    }

    resetState() {
        this.score     = 0;
        this.moves     = 0;
        this.history   = [];
        this.deck      = [];
        this.isDealing = false;

        clearTimeout(this._busyTimer);
        clearTimeout(this._autoFoundationTimer);
        this.isBusy = false;

        // [FL-5] dragLayer の孤立カードをクリア
        if (this.ui.dragLayer) {
            Array.from(this.ui.dragLayer.children).forEach(el => el.remove());
        }

        // dragState をリセット
        this.dragState = {
            isDragging:   false,
            cards:        [],
            originPileId: null,
            offset:       { x: 0, y: 0 },
            startPos:     { x: 0, y: 0 }
        };

        document.querySelectorAll('.pile').forEach(pile => {
            Array.from(pile.children).forEach(child => {
                if (!child.classList.contains('reload-icon')) child.remove();
            });
        });
    }

    createDeck() {
        let id = 0;
        SUITS.forEach(suit => RANKS.forEach(rank => {
            this.deck.push(new Card(suit, rank, id++));
        }));
        this.deck = Utils.shuffle(this.deck);
        if (this.isEasyMode()) this.makeDeckEasy();
    }

    makeDeckEasy() {
        const aces    = this.deck.filter(c => c.rank === 1);
        const twos    = this.deck.filter(c => c.rank === 2).slice(0, 3);
        const targets = [0, 2, 5, 9, 14, 20, 27];
        [...aces, ...twos].forEach((card, i) => {
            const ti = targets[i], ci = this.deck.indexOf(card);
            [this.deck[ti], this.deck[ci]] = [this.deck[ci], this.deck[ti]];
        });
    }

    // =========================================
    // カード配布アニメーション
    // =========================================
    dealCardsAnimated() {
        this.isDealing = true;
        this.dealCards();

        const stockRect      = document.getElementById('stock').getBoundingClientRect();
        const tableauCardEls = [];
        for (let i = 0; i < 7; i++) {
            Array.from(document.getElementById(`tableau-${i}`).querySelectorAll('.card'))
                .forEach(el => tableauCardEls.push(el));
        }

        tableauCardEls.forEach((el, i) => {
            const r  = el.getBoundingClientRect();
            const dx = stockRect.left + stockRect.width  / 2 - (r.left + r.width  / 2);
            const dy = stockRect.top  + stockRect.height / 2 - (r.top  + r.height / 2);
            el.style.transition = 'none';
            el.style.transform  = `translate(${dx}px,${dy}px) scale(0.6)`;
            el.style.opacity    = '0';
            setTimeout(() => {
                el.style.transition = 'transform 0.28s cubic-bezier(0.22,1,0.36,1), opacity 0.15s ease-out';
                el.style.transform  = 'translate(0,0) scale(1)';
                el.style.opacity    = '1';
            }, 30 + i * 38);
        });

        let ci = 0;
        let lastFlipAt = 0;
        for (let i = 0; i < 7; i++) {
            ci += i;
            const topEl  = tableauCardEls[ci];
            const card   = this.getCardById(parseInt(topEl.dataset.id));
            const flipAt = 30 + ci * 38 + 340;
            lastFlipAt   = flipAt;
            setTimeout(() => {
                topEl.style.transition = '';
                topEl.style.transform  = '';
                topEl.style.opacity    = '';
                card.flip(true, true);
                this.playSound('flip');
            }, flipAt);
            ci++;
        }

        const total = lastFlipAt + 300 + 100;
        setTimeout(() => {
            tableauCardEls.forEach(el => {
                el.style.transition = '';
                el.style.transform  = '';
                el.style.opacity    = '';
            });
            this.isDealing = false;
        }, total);
    }

    dealCards() {
        let ci = 0;
        for (let i = 0; i < 7; i++) {
            const pileId = `tableau-${i}`;
            const pileEl = document.getElementById(pileId);
            for (let j = 0; j <= i; j++) {
                const card = this.deck[ci++];
                card.currentPileId        = pileId;
                pileEl.appendChild(card.element);
                card.element.style.top    = `${j * this.tableauOffsetY}px`;
                card.element.style.zIndex = j + 10;
            }
        }
        const stockPile = document.getElementById('stock');
        while (ci < this.deck.length) {
            const card = this.deck[ci++];
            card.currentPileId     = 'stock';
            card.flip(false);
            stockPile.appendChild(card.element);
            card.element.style.top = '0px';
        }
    }

    // =========================================
    // タイマー
    // =========================================
    startTimer() {
        this.stopTimer();
        this.secondsElapsed = 0;
        this.updateTimerDisplay();
        this.timerInterval = setInterval(() => {
            this.secondsElapsed++;
            this.updateTimerDisplay();
        }, 1000);
    }

    resumeTimer() {
        this.stopTimer();
        this.timerInterval = setInterval(() => {
            this.secondsElapsed++;
            this.updateTimerDisplay();
        }, 1000);
    }

    stopTimer() {
        if (this.timerInterval) {
            clearInterval(this.timerInterval);
            this.timerInterval = null;
        }
    }

    updateTimerDisplay() {
        const m = String(Math.floor(this.secondsElapsed / 60)).padStart(2, '0');
        const s = String(this.secondsElapsed % 60).padStart(2, '0');
        this.ui.timer.textContent = `${m}:${s}`;
    }

    // =========================================
    // イベントバインド
    // =========================================
    bindEvents() {
        const bl = this._boundListeners;

        bl.mousedown   = e => { if (e.button !== 2) this.onMouseDown(e); };
        bl.mousemove   = e => this.onInputMove(e);
        bl.mouseup     = e => { if (e.button !== 2) this.onMouseUp(e); };
        bl.touchstart  = e => this.onTouchStart(e);
        bl.touchmove   = e => { e.preventDefault(); this.onInputMove(e.touches[0]); };
        bl.touchend    = e => this.onTouchEnd(e);
        bl.contextmenu = e => {
            const cardEl = e.target.closest('.card');
            if (cardEl) {
                e.preventDefault();
                const card = this.getCardById(parseInt(cardEl.dataset.id));
                if (card?.isFaceUp) this.autoMoveToFoundation(card);
            }
        };
        bl.keydown = e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
                e.preventDefault();
                this.undo();
            }
            if (e.key.toLowerCase() === 'h') this.showHint();
        };

        window.addEventListener('mousedown',   bl.mousedown);
        window.addEventListener('mousemove',   bl.mousemove);
        window.addEventListener('mouseup',     bl.mouseup);
        window.addEventListener('touchstart',  bl.touchstart,  { passive: false });
        window.addEventListener('touchmove',   bl.touchmove,   { passive: false });
        window.addEventListener('touchend',    bl.touchend);
        window.addEventListener('contextmenu', bl.contextmenu);
        window.addEventListener('keydown',     bl.keydown);

        this.ui.diffSelect.addEventListener('change', () => {
            if (confirm('難易度を変更して新しいゲームを始めますか？')) {
                this.initGame();
            } else {
                this.ui.diffSelect.value = document.body.dataset.difficulty || 'normal';
            }
        });

        document.getElementById('btn-new-game').addEventListener('click', () => {
            if (confirm('新しいゲームを始めますか？')) this.initGame();
        });
        document.getElementById('btn-play-again').addEventListener('click', () => this.initGame());
        document.getElementById('btn-home').addEventListener('click',     () => showHomeScreen());
        document.getElementById('btn-win-home').addEventListener('click', () => showHomeScreen());
        this.ui.undoBtn.addEventListener('click', () => this.undo());
        this.ui.hintBtn.addEventListener('click', () => this.showHint());
        this.ui.autoBtn.addEventListener('click', () => this.executeAutoComplete());
    }

    destroy() {
        const bl = this._boundListeners;
        window.removeEventListener('mousedown',   bl.mousedown);
        window.removeEventListener('mousemove',   bl.mousemove);
        window.removeEventListener('mouseup',     bl.mouseup);
        window.removeEventListener('touchstart',  bl.touchstart);
        window.removeEventListener('touchmove',   bl.touchmove);
        window.removeEventListener('touchend',    bl.touchend);
        window.removeEventListener('contextmenu', bl.contextmenu);
        window.removeEventListener('keydown',     bl.keydown);
        clearTimeout(this._busyTimer);
        clearTimeout(this._autoFoundationTimer);
        this.stopTimer();
    }

    // =========================================
    // マウスイベント
    // =========================================
    onMouseDown(e) {
        if (this.isDealing || this.isBusy) return;
        const target = document.elementFromPoint(e.clientX, e.clientY);
        if (!target) return;
        if (target.closest('#stock')) { this.handleStockClick(); return; }
        this._startDragFromTarget(e.clientX, e.clientY, target);
    }
    onMouseUp(e) { this._handleInputEnd(e.clientX, e.clientY); }

    // =========================================
    // タッチイベント
    // =========================================
    onTouchStart(e) {
        if (this.isDealing || this.isBusy) return;
        const touch  = e.touches[0];
        const target = document.elementFromPoint(touch.clientX, touch.clientY);
        if (!target) return;

        if (target.closest('#stock')) {
            this._stockTouchPending = true;
            this._stockTouchPos     = { x: touch.clientX, y: touch.clientY };
            e.preventDefault();
            return;
        }

        this._stockTouchPending = false;
        this._startDragFromTarget(touch.clientX, touch.clientY, target);
    }

    onTouchEnd(e) {
        const touch = e.changedTouches[0];

        if (this._stockTouchPending) {
            this._stockTouchPending = false;
            const dx = Math.abs(touch.clientX - (this._stockTouchPos?.x ?? touch.clientX));
            const dy = Math.abs(touch.clientY - (this._stockTouchPos?.y ?? touch.clientY));
            if (dx < 12 && dy < 12) {
                const now = Date.now();
                if (now - this._stockLastClickAt >= this._stockCooldown) {
                    this._stockLastClickAt = now;
                    this.handleStockClick();
                }
            }
            return;
        }

        this._handleInputEnd(touch.clientX, touch.clientY);
    }

    // =========================================
    // 共通: ドラッグ開始判定
    // =========================================
    _startDragFromTarget(clientX, clientY, target) {
        const cardEl = target.closest('.card');
        if (!cardEl) return;
        const card = this.getCardById(parseInt(cardEl.dataset.id));
        if (!card || !card.isFaceUp || card.currentPileId === 'stock') return;

        const pileEl = document.getElementById(card.currentPileId);
        if (!pileEl) return;

        if (card.currentPileId === 'waste' || card.currentPileId.startsWith('foundation')) {
            if (pileEl.lastElementChild !== card.element) return;
        }

        if (card.currentPileId.startsWith('tableau')) {
            const inPile   = this.getPileCards(pileEl).map(el => this.getCardById(parseInt(el.dataset.id)));
            const startIdx = inPile.findIndex(c => c?.id === card.id);
            if (startIdx < 0) return;
            const moving = inPile.slice(startIdx);
            if (!this.isValidTableauRun(moving)) {
                this.normalizeBoardState();
                return;
            }
        }

        // [FL-5] dragLayer に孤立カードがあれば先にクリーンアップ
        this._cleanupDragLayer();

        this.startDrag(card, clientX, clientY);
    }

    // =========================================
    // [FL-5] dragLayer の孤立カードを強制クリーンアップ
    // =========================================
    _cleanupDragLayer() {
        const dragLayer = this.ui.dragLayer;
        if (!dragLayer) return;
        const orphans = Array.from(dragLayer.children).filter(el => el.classList.contains('card'));
        if (orphans.length === 0) return;

        orphans.forEach(el => {
            const card = this.getCardById(parseInt(el.dataset.id));
            if (!card) { el.remove(); return; }

            // 最後に所属していたパイルに戻す
            const pile = document.getElementById(card.currentPileId);
            if (pile) {
                el.getAnimations().forEach(a => a.finish());
                el.style.transform = '';
                el.style.position  = 'absolute';
                el.style.left      = '0';
                el.style.right     = '';
                el.style.width     = '';
                el.style.top       = '0px';
                pile.appendChild(el);
            } else {
                el.remove();
            }
        });
        this.normalizeBoardState();
    }

    // =========================================
    // 共通: 入力終了（ドロップ判定）
    // =========================================
    _handleInputEnd(clientX, clientY) {
        if (!this.dragState.isDragging) return;
        this.removeTargetHighlights();

        const dist     = Math.hypot(clientX - this.dragState.startPos.x, clientY - this.dragState.startPos.y);
        const leadCard = this.dragState.cards[0];

        if (dist < 5) {
            this.cancelMove();
            const now = Date.now();
            if (this.isMobile) {
                // モバイルはシングルタップでオートファンデーション
                this.autoMoveToFoundation(leadCard);
                this.lastClickTime = 0;
            } else if (this.lastClickTime
                && (now - this.lastClickTime) < GAME_CONFIG.DOUBLE_CLICK_DELAY
                && this.lastClickedCardId === leadCard.id) {
                this.autoMoveToFoundation(leadCard);
                this.lastClickTime = 0;
            } else {
                this.lastClickTime     = now;
                this.lastClickedCardId = leadCard.id;
            }
        } else {
            this.attemptDrop(clientX, clientY);
            this.lastClickTime = 0;
        }

        // dragLayer に取り残されたカードがあれば強制クリーンアップ
        this._cleanupDragLayer();

        // [FL-4] dragState を完全リセット
        this.dragState.isDragging   = false;
        this.dragState.cards        = [];
        this.dragState.originPileId = null;
    }

    // =========================================
    // ドラッグ開始
    // =========================================
    startDrag(card, clientX, clientY) {
        const pileEl   = document.getElementById(card.currentPileId);
        const inPile   = this.getPileCards(pileEl);
        const startIdx = inPile.indexOf(card.element);
        const moving   = inPile.slice(startIdx).map(el => this.getCardById(parseInt(el.dataset.id)));
        if (!moving.length) return;
        if (card.currentPileId.startsWith('tableau') && !this.isValidTableauRun(moving)) {
            this.normalizeBoardState();
            return;
        }

        this.dragState = {
            isDragging:   true,
            cards:        moving,
            originPileId: card.currentPileId,
            startPos:     { x: clientX, y: clientY },
            offset:       {
                x: clientX - card.element.getBoundingClientRect().left,
                y: clientY - card.element.getBoundingClientRect().top
            }
        };

        moving.forEach((c, i) => {
            const r = c.element.getBoundingClientRect();
            // 既存アニメを終了してから dragging 状態へ
            c.element.getAnimations().forEach(a => a.finish());
            c.element.style.transform = '';
            c.element.classList.add('dragging');
            this.ui.dragLayer.appendChild(c.element);
            c.element.style.position = 'fixed';
            c.element.style.left     = `${r.left}px`;
            c.element.style.top      = `${r.top}px`;
            c.element.style.right    = '';
            c.element.style.width    = 'var(--card-base-width)';
            c.element.style.zIndex   = 9999 + i;
        });

        this.highlightValidTargets(moving[0]);
        if (this.dragState.originPileId === 'waste') this.updateWasteLayout(false);
    }

    highlightValidTargets(leadCard) {
        [...document.querySelectorAll('.tableau'), ...document.querySelectorAll('.foundation')]
            .forEach(pile => {
                if (pile.id !== leadCard.currentPileId && this.validateMove(leadCard, pile))
                    pile.classList.add('valid-drop-target');
            });
    }

    removeTargetHighlights() {
        document.querySelectorAll('.valid-drop-target').forEach(el => el.classList.remove('valid-drop-target'));
    }

    onInputMove(e) {
        if (!this.dragState.isDragging) return;
        const { x, y } = this.dragState.offset;
        this.dragState.cards.forEach((card, i) => {
            card.element.style.left = `${e.clientX - x}px`;
            card.element.style.top  = `${e.clientY - y + i * this.tableauOffsetY}px`;
        });
    }

    autoMoveToFoundation(card) {
        if (!card) return;
        const pileEl = document.getElementById(card.currentPileId);
        if (pileEl?.lastElementChild !== card.element) return;

        for (let i = 0; i < 4; i++) {
            const t = document.getElementById(`foundation-${i}`);
            // 一時的に dragState を設定して validateMove を呼ぶ
            const prevCards        = this.dragState.cards;
            const prevOrigin       = this.dragState.originPileId;
            this.dragState.cards        = [card];
            this.dragState.originPileId = card.currentPileId;
            if (this.validateMove(card, t)) {
                this.executeMove(t.id);
                this.dragState.cards        = [];
                this.dragState.originPileId = null;
                return;
            }
            this.dragState.cards        = prevCards;
            this.dragState.originPileId = prevOrigin;
        }
        // 移動できなかった場合も安全にリセット
        this.dragState.cards        = [];
        this.dragState.originPileId = null;
    }

    showHint() {
        document.querySelectorAll('.hint-active').forEach(el => el.classList.remove('hint-active'));

        const movable  = this.deck.filter(c => c.isFaceUp && c.currentPileId !== 'stock');
        const allPiles = [
            ...document.querySelectorAll('.foundation'),
            ...document.querySelectorAll('.tableau')
        ];
        let best = null;

        for (const card of movable) {
            const orig   = this.dragState.cards;
            const pileEl = document.getElementById(card.currentPileId);
            const inPile = this.getPileCards(pileEl);
            const si     = inPile.indexOf(card.element);
            this.dragState.cards = si >= 0
                ? inPile.slice(si).map(el => this.getCardById(parseInt(el.dataset.id)))
                : [card];

            let useful = false;
            for (const pile of allPiles) {
                if (pile.id !== card.currentPileId && this.validateMove(card, pile)) {
                    useful = true; break;
                }
            }

            this.dragState.cards = orig;
            if (useful) { best = card; break; }
        }

        if (best) {
            best.element.classList.add('hint-active');
            setTimeout(() => best.element.classList.remove('hint-active'), 1800);
        } else {
            const stock = document.getElementById('stock');
            const waste = document.getElementById('waste');
            if (Array.from(stock.children).some(el => el.classList.contains('card')) || waste.children.length > 0) {
                stock.classList.add('hint-active');
                setTimeout(() => stock.classList.remove('hint-active'), 1800);
            } else {
                alert('これ以上動かせるカードがありません！Undoで戻るか、New Gameを押してください。');
            }
        }
    }

    attemptDrop(x, y) {
        const lead     = this.dragState.cards[0];
        const leadRect = lead.element.getBoundingClientRect();
        let best = null, maxA = 0;

        [...document.querySelectorAll('.tableau'), ...document.querySelectorAll('.foundation')]
            .forEach(pile => {
                const r    = pile.lastElementChild
                    ? pile.lastElementChild.getBoundingClientRect()
                    : pile.getBoundingClientRect();
                const area = Utils.getIntersectionArea(leadRect, r);
                if (area > maxA) { maxA = area; best = pile; }
            });

        if (best && this.validateMove(lead, best)) {
            this.executeMove(best.id);
            this.playSound('drop');
        } else {
            this.cancelMove();
            this.playSound('cancel');
        }
    }

    validateMove(card, targetPileEl) {
        const { type } = Utils.parsePileId(targetPileEl.id);
        const topEl    = targetPileEl.lastElementChild;
        const topCard  = (topEl?.classList.contains('card'))
            ? this.getCardById(parseInt(topEl.dataset.id))
            : null;

        if (type === 'foundation') {
            if (this.dragState.cards.length > 1) return false;
            return card.canPlaceOnFoundation(targetPileEl.dataset.suit, topCard ? topCard.rank : 0);
        }
        if (type === 'tableau') {
            if (!topCard) return card.rank === 13;
            return card.canPlaceOnTableau(topCard);
        }
        return false;
    }

    // =========================================
    // [FL-1] animateMove: onfinish で transform を明示クリア
    // =========================================
    animateMove(cards, domUpdateCallback) {
        if (!cards || cards.length === 0) { domUpdateCallback(); return; }

        const rects = cards.map(c => {
            c.element.getAnimations().forEach(a => a.finish());
            c.element.style.transform = ''; // 残留 transform をクリア
            return c.element.getBoundingClientRect();
        });

        domUpdateCallback();

        cards.forEach((c, i) => {
            const r  = c.element.getBoundingClientRect();
            const dx = rects[i].left - r.left;
            const dy = rects[i].top  - r.top;
            if (Math.abs(dx) < 1 && Math.abs(dy) < 1) return; // ズレなし → スキップ

            const origZ = c.element.style.zIndex;
            c.element.style.zIndex = 9999 + i;

            const anim = c.element.animate(
                [{ transform: `translate(${dx}px,${dy}px)` }, { transform: 'translate(0,0)' }],
                { duration: GAME_CONFIG.ANIMATION_SPEED || 200, easing: 'cubic-bezier(0.22,1,0.36,1)', fill: 'none' }
            );
            // [FL-1] アニメ終了後に transform を '' にリセット（残留防止）
            anim.onfinish = () => {
                c.element.style.transform = '';
                c.element.style.zIndex    = origZ;
            };
            anim.oncancel = () => {
                c.element.style.transform = '';
            };
        });
    }

    // =========================================
    // カード移動実行
    // =========================================
    executeMove(targetPileId) {
        const movingCards  = [...this.dragState.cards];
        const originPileId = this.dragState.originPileId;
        if (!movingCards.length || !originPileId) return;

        const rec = {
            cards:   movingCards.map(c => c.id),
            from:    originPileId,
            to:      targetPileId,
            score:   this.score,
            flipped: false
        };

        const targetPile      = document.getElementById(targetPileId);
        const { type: tType } = Utils.parsePileId(targetPileId);

        const movedCard = movingCards[0];
        this.lockInteractions();

        this.animateMove(movingCards, () => {
            movingCards.forEach(card => {
                card.element.classList.remove('dragging');
                card.element.style.transform = '';
                card.element.style.position  = 'absolute';
                card.element.style.left      = '0';
                card.element.style.right     = '';
                card.element.style.width     = '';
                if (tType === 'tableau') {
                    const n = this.getPileCards(targetPile).length;
                    card.element.style.top    = `${n * this.tableauOffsetY}px`;
                    card.element.style.zIndex = 10 + n;
                } else {
                    card.element.style.top    = '0px';
                    card.element.style.zIndex = 10;
                }
                targetPile.appendChild(card.element);
                card.currentPileId = targetPileId;
            });
            this.normalizeBoardState({ animateWaste: targetPileId === 'waste' });
        });

        setTimeout(() => movedCard.playDropEffect(), 220);

        // 元パイルのトップカードをめくる
        const originPile = document.getElementById(originPileId);
        if (originPile?.classList.contains('tableau') && originPile.children.length > 0) {
            const lastId = originPile.lastElementChild?.dataset?.id;
            if (lastId != null) {
                const lastCard = this.getCardById(parseInt(lastId));
                if (lastCard && !lastCard.isFaceUp) {
                    setTimeout(() => { lastCard.flip(true, true); this.playSound('flip'); }, 180);
                    rec.flipped = true;
                    this.addScore(SCORING.TURN_OVER_TABLEAU_CARD, lastCard.element);
                }
            }
        }

        // スコア加算
        if (tType === 'foundation') {
            if (originPileId === 'waste') {
                this.addScore(SCORING.WASTE_TO_FOUNDATION, movedCard.element);
            } else {
                this.addScore(SCORING.TABLEAU_TO_FOUNDATION, movedCard.element);
            }
            this.playSound('foundation');
        } else if (tType === 'tableau' && originPileId === 'waste') {
            this.addScore(SCORING.WASTE_TO_TABLEAU, movedCard.element);
        } else if (tType === 'tableau' && originPileId.startsWith('foundation')) {
            this.addScore(SCORING.FOUNDATION_TO_TABLEAU, movedCard.element);
        }

        this.history.push(rec);
        this.moves++;
        this.updateUI();
        this.checkWinCondition();
        this.checkAutoCompleteAvailable();

        if (tType !== 'foundation') {
            this._scheduleAutoFoundation();
        }
    }

    // =========================================
    // 移動後の自動 foundation 送り
    // [FL-7] dragState を直接汚染しない専用処理
    // =========================================
    _scheduleAutoFoundation() {
        if (this._autoFoundationTimer) clearTimeout(this._autoFoundationTimer);
        this._autoFoundationTimer = setTimeout(() => {
            this._tryAutoFoundation();
        }, 350);
    }

    _tryAutoFoundation() {
        if (this.isBusy || this.isDealing) return;

        // foundation の現在トップランクを取得
        const foundationTops = {};
        for (let i = 0; i < 4; i++) {
            const f = document.getElementById(`foundation-${i}`);
            const suit = f?.dataset?.suit;
            if (!suit) continue;
            const topEl = f ? Array.from(f.children).filter(c => c.classList.contains('card')).pop() : null;
            const topCard = topEl ? this.getCardById(parseInt(topEl.dataset.id)) : null;
            foundationTops[suit] = topCard ? topCard.rank : 0;
        }

        const isSafeToAutoMove = (card) => {
            const minOppositeRank = Math.min(
                foundationTops['hearts']   ?? 0,
                foundationTops['diamonds'] ?? 0
            );
            const minBlackRank = Math.min(
                foundationTops['spades'] ?? 0,
                foundationTops['clubs']  ?? 0
            );
            if (card.color === 'red')   return card.rank <= minBlackRank + 1;
            if (card.color === 'black') return card.rank <= minOppositeRank + 1;
            return false;
        };

        // [FL-7] validateMove に必要な dragState を一時設定し、終わったら必ず戻す
        const _execAutoMove = (card) => {
            const savedCards  = this.dragState.cards;
            const savedOrigin = this.dragState.originPileId;
            try {
                for (let i = 0; i < 4; i++) {
                    const t = document.getElementById(`foundation-${i}`);
                    this.dragState.cards        = [card];
                    this.dragState.originPileId = card.currentPileId;
                    if (this.validateMove(card, t)) {
                        this.executeMove(t.id);
                        return true;
                    }
                }
            } finally {
                // 移動しなかった場合は必ず復元
                if (this.dragState.cards.length > 0 &&
                    this.dragState.cards[0] === card &&
                    this.dragState.originPileId === card.currentPileId) {
                    this.dragState.cards        = savedCards;
                    this.dragState.originPileId = savedOrigin;
                }
            }
            return false;
        };

        // waste トップをチェック
        const waste = document.getElementById('waste');
        const wasteTopEl = waste
            ? Array.from(waste.children).filter(c => c.classList.contains('card')).pop()
            : null;
        if (wasteTopEl) {
            const wasteCard = this.getCardById(parseInt(wasteTopEl.dataset.id));
            if (wasteCard && isSafeToAutoMove(wasteCard)) {
                if (_execAutoMove(wasteCard)) return;
            }
        }

        // tableau 各パイルのトップをチェック
        for (let i = 0; i < 7; i++) {
            const pile = document.getElementById(`tableau-${i}`);
            const topEl = pile
                ? Array.from(pile.children).filter(c => c.classList.contains('card')).pop()
                : null;
            if (!topEl) continue;
            const card = this.getCardById(parseInt(topEl.dataset.id));
            if (!card || !card.isFaceUp) continue;
            if (isSafeToAutoMove(card)) {
                if (_execAutoMove(card)) return;
            }
        }
    }

    cancelMove() {
        const movingCards  = [...this.dragState.cards];
        const originPileId = this.dragState.originPileId;
        const originPile   = document.getElementById(originPileId);
        if (!originPile || movingCards.length === 0) {
            // 何もできなくても dragState はリセット
            this.dragState.cards        = [];
            this.dragState.originPileId = null;
            return;
        }

        const { type: oType } = Utils.parsePileId(originPileId);
        const cardCount = this.getPileCards(originPile).length;
        this.lockInteractions();

        this.animateMove(movingCards, () => {
            movingCards.forEach((card, i) => {
                card.element.classList.remove('dragging');
                card.element.style.transform = '';
                card.element.style.position  = 'absolute';
                card.element.style.left      = '0';
                card.element.style.right     = '';
                card.element.style.width     = '';
                if (oType === 'tableau') {
                    card.element.style.top    = `${(cardCount + i) * this.tableauOffsetY}px`;
                    card.element.style.zIndex = 10 + cardCount + i;
                } else {
                    card.element.style.top    = '0px';
                    card.element.style.zIndex = 10;
                }
                originPile.appendChild(card.element);
                card.currentPileId = originPileId;
            });
            this.normalizeBoardState({ animateWaste: originPileId === 'waste' });
        });

        // [FL-6] cancelMove 後に dragState をリセット
        this.dragState.cards        = [];
        this.dragState.originPileId = null;
    }

    // =========================================
    // 山札クリック（Draw1 / Draw3）
    // =========================================
    handleStockClick() {
        if (this.isBusy) return;

        const stockPile  = document.getElementById('stock');
        const wastePile  = document.getElementById('waste');
        const stockCards = Array.from(stockPile.children).filter(el => el.classList.contains('card'));

        if (stockCards.length === 0) {
            if (wastePile.children.length === 0) { this._shakeStock(stockPile); return; }

            const wasteCards = Array.from(wastePile.children)
                .reverse()
                .map(el => this.getCardById(parseInt(el.dataset.id)));

            this.lockInteractions();
            this.animateMove(wasteCards, () => {
                wasteCards.forEach(card => {
                    card.flip(false);
                    card.currentPileId           = 'stock';
                    card.element.style.transform = '';
                    card.element.style.left      = '0px';
                    card.element.style.right     = '';
                    card.element.style.top       = '0px';
                    card.element.classList.remove('dragging');
                    stockPile.appendChild(card.element);
                });
                this.normalizeBoardState();
            });

            const prePenaltyScore = this.score;
            if (!this.isEasyMode()) this.addScore(SCORING.RECYCLE_STOCK, stockPile);
            this.history.push({ type: 'recycle', score: prePenaltyScore });
            this.playSound('recycle');

        } else {
            const toDraw     = Math.min(this.getDrawCount(), stockCards.length);
            const drawEls    = stockCards.slice(-toDraw).reverse();
            const drawnCards = drawEls.map(el => this.getCardById(parseInt(el.dataset.id)));
            const cardIds    = drawnCards.map(c => c.id);
            const totalLock  = Math.max((toDraw - 1) * 80 + (GAME_CONFIG.ANIMATION_SPEED || 200) + 120, 260);
            this.lockInteractions(totalLock);

            drawnCards.forEach((card, idx) => {
                setTimeout(() => {
                    this.animateMove([card], () => {
                        card.flip(true);
                        card.currentPileId           = 'waste';
                        card.element.style.transform = '';
                        card.element.classList.remove('dragging');
                        wastePile.appendChild(card.element);
                        this.updateWasteLayout(true);
                    });
                    this.playSound('draw');
                }, idx * 80);
            });

            this.history.push({ type: 'draw', cardIds, from: 'stock', to: 'waste' });
        }

        this.moves++;
        this.updateUI();
        this.checkAutoCompleteAvailable();
    }

    _shakeStock(stockPile) {
        stockPile.classList.remove('empty-shake');
        void stockPile.offsetWidth;
        stockPile.classList.add('empty-shake');
        setTimeout(() => stockPile.classList.remove('empty-shake'), 450);
        this.playSound('cancel');
    }

    // =========================================
    // Undo
    // =========================================
    undo() {
        if (this.isBusy || this.isHardMode() || this.history.length === 0) return;

        const wasWin = !this.ui.winScreen.classList.contains('hidden');
        if (wasWin) {
            this.ui.winScreen.classList.add('hidden');
            this.resumeTimer();
        }

        const last      = this.history.pop();
        const stockPile = document.getElementById('stock');
        const wastePile = document.getElementById('waste');
        this.lockInteractions();

        if (last.type === 'recycle') {
            const cards = Array.from(stockPile.children)
                .filter(c => c.classList.contains('card'))
                .reverse()
                .map(el => this.getCardById(parseInt(el.dataset.id)));

            this.animateMove(cards, () => {
                cards.forEach(card => {
                    card.flip(true);
                    card.currentPileId           = 'waste';
                    card.element.style.transform = '';
                    card.element.classList.remove('dragging');
                    wastePile.appendChild(card.element);
                });
                this.normalizeBoardState({ animateWaste: true });
            });
            this.score = last.score;

        } else if (last.type === 'draw') {
            const ids   = last.cardIds || (last.cardId != null ? [last.cardId] : []);
            const cards = ids.map(id => this.getCardById(id));

            [...cards].reverse().forEach(card => {
                this.animateMove([card], () => {
                    card.flip(false);
                    card.currentPileId           = last.from;
                    card.element.style.transform = '';
                    card.element.style.left      = '0px';
                    card.element.style.right     = '';
                    card.element.classList.remove('dragging');
                    document.getElementById(last.from).appendChild(card.element);
                });
            });
            this.normalizeBoardState();

        } else if (last.cards) {
            const fromPile        = document.getElementById(last.from);
            const { type: fType } = Utils.parsePileId(last.from);
            const cards           = last.cards.map(id => this.getCardById(id));

            this.animateMove(cards, () => {
                cards.forEach(card => {
                    const n = this.getPileCards(fromPile).length;
                    card.element.style.transform = '';
                    card.element.classList.remove('dragging');
                    if (fType === 'tableau') {
                        card.element.style.top    = `${n * this.tableauOffsetY}px`;
                        card.element.style.zIndex = 10 + n;
                    } else {
                        card.element.style.top = '0px';
                    }
                    card.currentPileId = last.from;
                    fromPile.appendChild(card.element);
                });
                this.normalizeBoardState({ animateWaste: last.from === 'waste' });
            });

            if (last.flipped) {
                const inPile = Array.from(fromPile.children).filter(el => el.classList.contains('card'));
                const ti     = inPile.length - last.cards.length - 1;
                if (ti >= 0) {
                    const c = this.getCardById(parseInt(inPile[ti].dataset.id));
                    if (c) c.flip(false);
                }
            }
            this.score = last.score;
        }

        this.updateUI();
        this.checkAutoCompleteAvailable();
    }

    addScore(amount, refEl) {
        this.score += amount;
        if (!this.ui.scorePopupLayer) return;
        const popup = document.createElement('div');
        popup.className   = 'score-popup';
        popup.textContent = amount > 0 ? `+${amount}` : `${amount}`;
        popup.style.color = amount > 0 ? '#f1c40f' : '#e74c3c';
        try {
            const r          = refEl.getBoundingClientRect();
            popup.style.left = `${r.left + r.width / 2 - 18}px`;
            popup.style.top  = `${r.top}px`;
        } catch (_) {
            popup.style.left = '80px';
            popup.style.top  = '80px';
        }
        this.ui.scorePopupLayer.appendChild(popup);
        setTimeout(() => popup.remove(), 950);
    }

    checkWinCondition() {
        let n = 0;
        for (let i = 0; i < 4; i++) n += document.getElementById(`foundation-${i}`).children.length;
        if (n !== 52) return;
        this.stopTimer();
        this.ui.autoBtn.style.display = 'none';
        this.ui.hintBtn.disabled      = true;
        this.ui.winTime.textContent   = this.ui.timer.textContent;
        this.ui.winScore.textContent  = this.score;
        this.ui.winMoves.textContent  = this.moves;
        const isNewRecord = this._saveRecord();
        this._showBestRecord(isNewRecord);
        setTimeout(() => {
            this.ui.winScreen.classList.remove('hidden');
            this.launchConfetti();
            this.playSound('win');
        }, 400);
    }

    async executeAutoComplete() {
        this.ui.autoBtn.style.display = 'none';
        let moving = true;
        while (moving) {
            moving = false;
            for (let i = 0; i < 7; i++) {
                const pile = document.getElementById(`tableau-${i}`);
                if (!pile.children.length) continue;
                const last = pile.lastElementChild;
                if (!last.classList.contains('card')) continue;
                const card = this.getCardById(parseInt(last.dataset.id));
                for (let j = 0; j < 4; j++) {
                    const t = document.getElementById(`foundation-${j}`);
                    this.dragState.cards        = [card];
                    this.dragState.originPileId = card.currentPileId;
                    if (this.validateMove(card, t)) {
                        this.executeMove(t.id);
                        moving = true;
                        await Utils.sleep(100);
                        break;
                    }
                }
                if (moving) break;
            }
        }
        // [FIX E] ループ後に明示リセット
        this.dragState.cards        = [];
        this.dragState.originPileId = null;
    }

    updateWasteLayout(animate = true) {
        const waste = document.getElementById('waste');
        if (!waste) return;
        const cards   = Array.from(waste.children).filter(el => el.classList.contains('card'));
        const shiftPx = this.isMobile
            ? (this.orientation === 'portrait' ? 10 : 14)
            : 20;

        cards.forEach((el, i) => {
            let shift = 0;
            if      (cards.length === 1) shift = 0;
            else if (cards.length === 2) shift = i === 0 ? 0 : 1;
            else { shift = i === cards.length - 1 ? 2 : i === cards.length - 2 ? 1 : 0; }

            const offset = `${shift * shiftPx}px`;
            el.style.top      = '0px';
            el.style.position = 'absolute';
            if (this.isLeftHanded()) {
                el.style.left  = '';
                el.style.right = offset;
            } else {
                el.style.left  = offset;
                el.style.right = '';
            }
            el.style.zIndex = 10 + i;
            const card = this.getCardById(parseInt(el.dataset.id));
            if (card) card.currentPileId = 'waste';
        });
    }

    checkAutoCompleteAvailable() {
        const stock = document.getElementById('stock');
        const waste = document.getElementById('waste');
        if (Array.from(stock.children).some(el => el.classList.contains('card')) || waste.children.length > 0) {
            this.ui.autoBtn.style.display = 'none'; return;
        }
        for (const t of document.querySelectorAll('.tableau')) {
            for (const cEl of Array.from(t.children).filter(c => c.classList.contains('card'))) {
                if (!this.getCardById(parseInt(cEl.dataset.id))?.isFaceUp) {
                    this.ui.autoBtn.style.display = 'none'; return;
                }
            }
        }
        this.ui.autoBtn.style.display = 'inline-block';
    }

    _saveRecord() {
        const key  = this._recordKey();
        const prev = (() => { try { return JSON.parse(localStorage.getItem(key)); } catch (_) { return null; } })();
        const cur  = { time: this.secondsElapsed, score: this.score, moves: this.moves };
        const better = !prev
            || cur.score > prev.score
            || (cur.score === prev.score && cur.time < prev.time);
        if (better) localStorage.setItem(key, JSON.stringify(cur));
        return better;
    }

    _recordKey() {
        return `solitaire_best_${this.getDifficulty()}`;
    }

    _showBestRecord(isNew) {
        const raw = (() => { try { return JSON.parse(localStorage.getItem(this._recordKey())); } catch (_) { return null; } })();
        if (!raw || !this.ui.bestRecord) return;
        const m  = String(Math.floor(raw.time / 60)).padStart(2, '0');
        const s  = String(raw.time % 60).padStart(2, '0');
        const el = this.ui.bestRecord;
        el.classList.remove('hidden', 'new-record');
        if (isNew) {
            el.textContent = '🏆 NEW BEST RECORD！';
            el.classList.add('new-record');
        } else {
            el.textContent = `📌 BEST: ${m}:${s}  ${raw.score}pt  ${raw.moves}moves`;
        }
    }

    launchConfetti() {
        const canvas = this.ui.confettiCanvas;
        canvas.style.display = 'block';
        canvas.width  = window.innerWidth;
        canvas.height = window.innerHeight;
        const ctx    = canvas.getContext('2d');
        const suits  = ['♠', '♥', '♦', '♣'];
        const colors = ['#f1c40f', '#e74c3c', '#3498db', '#2ecc71', '#9b59b6', '#e67e22', '#fff'];

        const ps = Array.from({ length: 130 }, () => ({
            x:        Math.random() * canvas.width,
            y:        -20 - Math.random() * 120,
            vx:       (Math.random() - 0.5) * 5,
            vy:       Math.random() * 3.5 + 2,
            color:    colors[Math.floor(Math.random() * colors.length)],
            suit:     suits[Math.floor(Math.random() * suits.length)],
            size:     Math.random() * 14 + 10,
            rotation: Math.random() * Math.PI * 2,
            rotSpeed: (Math.random() - 0.5) * 0.15,
            opacity:  1,
        }));

        let frame = 0;
        const go  = () => {
            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ps.forEach(p => {
                p.x += p.vx; p.y += p.vy;
                p.rotation += p.rotSpeed;
                p.vy += 0.06; p.vx *= 0.995;
                if (frame > 150) p.opacity = Math.max(0, p.opacity - 0.013);
                ctx.save();
                ctx.globalAlpha  = p.opacity;
                ctx.translate(p.x, p.y);
                ctx.rotate(p.rotation);
                ctx.fillStyle    = p.color;
                ctx.font         = `bold ${p.size}px Times New Roman`;
                ctx.textAlign    = 'center';
                ctx.textBaseline = 'middle';
                ctx.fillText(p.suit, 0, 0);
                ctx.restore();
            });
            if (++frame < 230) {
                requestAnimationFrame(go);
            } else {
                canvas.style.display = 'none';
                ctx.clearRect(0, 0, canvas.width, canvas.height);
            }
        };
        requestAnimationFrame(go);
    }

    playSound(type) {
        const ctx = this._getAudioCtx();
        if (!ctx) return;

        const s = {
            flip:       { f: 680,  d: 0.07, v: 0.08, t: 'sine'     },
            draw:       { f: 420,  d: 0.09, v: 0.07, t: 'sine'     },
            drop:       { f: 520,  d: 0.12, v: 0.10, t: 'triangle' },
            foundation: { f: 880,  d: 0.18, v: 0.12, t: 'sine'     },
            cancel:     { f: 220,  d: 0.12, v: 0.06, t: 'square'   },
            recycle:    { f: 300,  d: 0.15, v: 0.07, t: 'sawtooth' },
            win:        { f: 1046, d: 0.40, v: 0.14, t: 'sine'     },
        }[type] || { f: 440, d: 0.1, v: 0.08, t: 'sine' };

        const play = () => {
            const now = ctx.currentTime;
            const osc = ctx.createOscillator();
            const g   = ctx.createGain();
            osc.connect(g);
            g.connect(ctx.destination);
            osc.type            = s.t;
            osc.frequency.value = s.f;
            g.gain.setValueAtTime(s.v, now);
            g.gain.exponentialRampToValueAtTime(0.001, now + s.d);
            osc.start(now);
            osc.stop(now + s.d);
        };

        if (ctx.state === 'suspended') {
            ctx.resume().then(play).catch(() => {});
        } else {
            try { play(); } catch (_) {}
        }
    }

    _getAudioCtx() {
        if (!this._audioCtx) {
            try {
                this._audioCtx = new (window.AudioContext || window.webkitAudioContext)();
            } catch (_) {
                return null;
            }
        }
        return this._audioCtx;
    }

    updateUI() {
        this.ui.score.textContent  = this.score;
        this.ui.moves.textContent  = this.moves;
        this.ui.undoBtn.disabled   = this.history.length === 0 || this.isHardMode();
    }

    getCardById(id) { return this.deck.find(c => c.id === id); }
}


// =========================================
// グローバル: ホーム画面制御
// =========================================
let _orientationListenerAdded = false;

function checkOrientation() {
    const warn = document.getElementById('rotate-warning');
    const ja   = document.getElementById('rotate-warning-ja');
    const en   = document.getElementById('rotate-warning-en');
    const upd  = () => {
        const isMobileGame = document.body.dataset.device === 'mobile';
        const target = document.body.dataset.orientation || 'landscape';
        const isPortraitNow = window.innerHeight > window.innerWidth;
        const isMatched = target === 'portrait' ? isPortraitNow : !isPortraitNow;
        if (ja) ja.textContent = target === 'portrait' ? 'スマホを縦向きにしてください' : 'スマホを横向きにしてください';
        if (en) en.textContent = target === 'portrait'
            ? 'Please rotate your device to portrait'
            : 'Please rotate your device to landscape';
        warn.classList.toggle('hidden', !isMobileGame || isMatched);
    };
    upd();
    if (!_orientationListenerAdded) {
        window.addEventListener('resize', upd);
        window.addEventListener('orientationchange', upd);
        _orientationListenerAdded = true;
    }
}

function showHomeScreen() {
    document.getElementById('app').classList.add('hidden');
    document.getElementById('home-screen').style.display = 'flex';
    document.getElementById('rotate-warning')?.classList.add('hidden');
    const fsBanner = document.getElementById('fs-banner');
    if (fsBanner) fsBanner.style.display = 'none';
    hideMobileSetupChooser();
    if (window._gameInstance) {
        window._gameInstance.destroy();
        window._gameInstance = null;
    }
    document.body.classList.remove(
        'mobile-mode', 'pc-mode', 'left-handed', 'right-handed',
        'mobile-landscape', 'mobile-portrait'
    );
    delete document.body.dataset.device;
    delete document.body.dataset.handedness;
    delete document.body.dataset.orientation;
    exitFullscreen();
}

function hideMobileSetupChooser() {
    const panel = document.getElementById('mobile-setup-panel');
    const platformSelect = document.getElementById('platform-select');
    if (panel)          panel.classList.add('hidden');
    if (platformSelect) platformSelect.classList.remove('hidden');
}

function exitFullscreen() {
    try {
        if (document.fullscreenElement) document.exitFullscreen();
        else if (document.webkitFullscreenElement) document.webkitExitFullscreen();
    } catch (_) {}
}

// =========================================
// DOMContentLoaded: ホーム画面ボタン設定
// =========================================
document.addEventListener('DOMContentLoaded', () => {
    // PC ボタン
    document.getElementById('btn-pc')?.addEventListener('click', () => {
        document.body.classList.add('pc-mode');
        document.body.dataset.device = 'pc';
        document.getElementById('home-screen').style.display = 'none';
        document.getElementById('app').classList.remove('hidden');
        document.getElementById('rotate-warning')?.classList.add('hidden');
        window._gameInstance = new Game();
    });

    // スマホ ボタン
    document.getElementById('btn-mobile')?.addEventListener('click', () => {
        document.getElementById('platform-select').classList.add('hidden');
        document.getElementById('mobile-setup-panel').classList.remove('hidden');
    });

    // 戻るボタン
    document.getElementById('btn-mobile-back')?.addEventListener('click', () => {
        document.getElementById('mobile-setup-panel').classList.add('hidden');
        document.getElementById('platform-select').classList.remove('hidden');
    });

    // 向き選択
    document.querySelectorAll('[id^="btn-orientation-"]').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('[id^="btn-orientation-"]').forEach(b => b.classList.remove('selected'));
            btn.classList.add('selected');
        });
    });

    // 持ち手選択
    document.querySelectorAll('[id^="btn-handedness-"]').forEach(btn => {
        btn.addEventListener('click', () => {
            document.querySelectorAll('[id^="btn-handedness-"]').forEach(b => b.classList.remove('selected'));
            btn.classList.add('selected');
        });
    });

    // ゲーム開始
    document.getElementById('btn-mobile-start')?.addEventListener('click', () => {
        const orientationBtn = document.querySelector('[id^="btn-orientation-"].selected');
        const handednessBtn  = document.querySelector('[id^="btn-handedness-"].selected');
        const orientation    = orientationBtn?.id.replace('btn-orientation-', '') || 'landscape';
        const handedness     = handednessBtn?.id.replace('btn-handedness-', '') || 'right';

        document.body.classList.add('mobile-mode');
        document.body.classList.add(handedness === 'left' ? 'left-handed' : 'right-handed');
        document.body.classList.add(orientation === 'portrait' ? 'mobile-portrait' : 'mobile-landscape');
        document.body.dataset.device      = 'mobile';
        document.body.dataset.orientation = orientation;
        document.body.dataset.handedness  = handedness;

        document.getElementById('home-screen').style.display = 'none';
        document.getElementById('app').classList.remove('hidden');

        checkOrientation();
        window._gameInstance = new Game();
    });
});
