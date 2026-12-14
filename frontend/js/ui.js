/**
 * FedchBucket DAO — UI layer
 * -------------------------------------------------------------
 * Работает ТОЛЬКО через window.FedchBucketService (mockService.js
 * или web3Service.js). Прямых обращений к window.ethereum / Web3 нет.
 * Интерфейс сервиса: ARCHITECTURE.md §3 (FROZEN).
 */
(function () {
  'use strict';

  // ---------------------------
  // State
  // ---------------------------
  const state = {
    service: null,
    user: {
      address: '',
      isConnected: false,
      isFounder: false,
      votes: 0,
      sharePercent: 0,
      totalVotes: 0,
      chainId: 0,
      isCorrectNetwork: false,
    },
    founders: [],
    proposals: [],
    transfers: [],
    dao: { totalVotes: 0, foundersCount: 0, proposalsCount: 0, transferRequestsCount: 0 },
    loading: {
      connect: false,
      proposal: false,
      transfer: false,
    },
    pendingVotes: new Set(),      // proposalId
    pendingApprovals: new Set(),  // requestId
    refreshTimer: null,
    clockTimer: null,
  };

  // ---------------------------
  // Helpers
  // ---------------------------
  function $(id) {
    return document.getElementById(id);
  }

  function escapeHtml(value) {
    return String(value ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function shortAddr(addr) {
    if (!addr || typeof addr !== 'string') return '—';
    const a = addr.trim();
    if (a.length <= 12) return a;
    return a.slice(0, 6) + '…' + a.slice(-4);
  }

  function isZeroAddress(addr) {
    return /^0x0{40}$/i.test(String(addr || '').trim());
  }

  function toNum(value, fallback) {
    const n = Number(value);
    return Number.isFinite(n) ? n : (fallback ?? 0);
  }

  function formatVotes(value) {
    const n = toNum(value, 0);
    if (Number.isInteger(n)) return n.toLocaleString('ru-RU');
    return n.toLocaleString('ru-RU', { maximumFractionDigits: 4 });
  }

  function formatPercent(value) {
    const n = toNum(value, 0);
    const fixed = Math.abs(n - Math.round(n)) < 0.0001 ? 0 : 2;
    return n.toLocaleString('ru-RU', { minimumFractionDigits: fixed, maximumFractionDigits: 2 }) + '%';
  }

  function formatDateTime(unixSeconds) {
    const ts = toNum(unixSeconds, 0);
    if (!ts) return '—';
    const d = new Date(ts * 1000);
    if (Number.isNaN(d.getTime())) return '—';
    return d.toLocaleString('ru-RU', {
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  }

  function formatDuration(seconds) {
    const s = Math.max(0, Math.floor(toNum(seconds, 0)));
    const days = Math.floor(s / 86400);
    const hours = Math.floor((s % 86400) / 3600);
    const mins = Math.floor((s % 3600) / 60);
    if (days > 0) return `${days} д ${hours} ч ${mins} мин`;
    if (hours > 0) return `${hours} ч ${mins} мин`;
    if (mins > 0) return `${mins} мин`;
    return `${s} сек`;
  }

  function nowSec() {
    return Math.floor(Date.now() / 1000);
  }

  function getService() {
    return window.FedchBucketService || window.web3Service || window.mockService || null;
  }

  function isConnected() {
    return !!(state.user && state.user.isConnected && state.user.address);
  }

  function canTransact() {
    return isConnected() && !!state.user.isCorrectNetwork && !!state.user.isFounder;
  }

  function getTxExplorerUrl(hash) {
    // For Sepolia (11155111) by default; for other networks we still show hash.
    const chainId = toNum(state.user && state.user.chainId, 0);
    if (chainId === 11155111 && hash) {
      return 'https://sepolia.etherscan.io/tx/' + encodeURIComponent(hash);
    }
    return '';
  }

  function errorMessage(err, fallback) {
    if (!err) return fallback || 'Неизвестная ошибка.';
    if (typeof err === 'string') return err;
    if (err.message) return String(err.message);
    return fallback || 'Неизвестная ошибка.';
  }

  function normalizeError(err) {
    const message = errorMessage(err, 'Произошла ошибка.');
    const code = err && err.code ? String(err.code) : '';
    return { code, message };
  }

  function setText(id, value) {
    const el = $(id);
    if (el) el.textContent = value;
  }

  function setHtml(id, html) {
    const el = $(id);
    if (el) el.innerHTML = html;
  }

  function debounce(fn, delay) {
    let t = null;
    return function (...args) {
      clearTimeout(t);
      t = setTimeout(() => fn.apply(this, args), delay);
    };
  }

  function scheduleRefresh(reason) {
    // Debounced refresh to coalesce bursts of events.
    clearTimeout(state.refreshTimer);
    state.refreshTimer = setTimeout(() => {
      refreshAll({ silent: true, reason: reason || 'event' });
    }, 250);
  }
  // ---------------------------
  // Toasts
  // ---------------------------
  function showToast({ type = 'info', title = '', message = '', duration = 5200, html = false }) {
    const container = $('toast-container');
    if (!container) return;

    const toast = document.createElement('div');
    toast.className = `toast toast-${type}`;

    const iconMap = { success: '✓', error: '!', warn: '!', info: 'i' };
    const icon = iconMap[type] || 'i';

    const msgHtml = html ? message : escapeHtml(message);
    toast.innerHTML = `
      <div class="toast-icon" aria-hidden="true">${icon}</div>
      <div class="toast-body">
        ${title ? `<div class="toast-title">${escapeHtml(title)}</div>` : ''}
        <div class="toast-message">${msgHtml}</div>
      </div>
      <button type="button" class="toast-close" aria-label="Закрыть уведомление" title="Закрыть">×</button>
    `;

    const close = () => {
      if (toast.classList.contains('is-leaving')) return;
      toast.classList.add('is-leaving');
      toast.addEventListener('animationend', () => toast.remove(), { once: true });
    };

    toast.querySelector('.toast-close').addEventListener('click', close);
    container.appendChild(toast);

    if (duration > 0) {
      setTimeout(close, duration);
    }
  }

  function toastSuccess(title, message, txHash) {
    let msg = escapeHtml(message || '');
    if (txHash) {
      const url = getTxExplorerUrl(txHash);
      const short = shortAddr(txHash);
      if (url) {
        msg += (msg ? '<br>' : '') + `Tx: <a href="${escapeHtml(url)}" target="_blank" rel="noopener noreferrer" title="${escapeHtml(txHash)}">${escapeHtml(short)}</a>`;
      } else {
        msg += (msg ? '<br>' : '') + `Tx: <span class="mono" title="${escapeHtml(txHash)}">${escapeHtml(short)}</span>`;
      }
    }
    showToast({ type: 'success', title: title || 'Успешно', message: msg, duration: 7000, html: true });
  }

  function toastError(err, fallbackTitle) {
    const e = normalizeError(err);
    showToast({ type: 'error', title: fallbackTitle || 'Ошибка', message: e.message, duration: 7000 });
  }

  function toastInfo(title, message) {
    showToast({ type: 'info', title, message, duration: 4500 });
  }

  function toastWarn(title, message) {
    showToast({ type: 'warn', title, message, duration: 6000 });
  }

  // ---------------------------
  // Loading / button helpers
  // ---------------------------
  function setButtonLoading(btn, loading, loadingText) {
    if (!btn) return;
    if (loading) {
      if (!btn.dataset.originalText) {
        btn.dataset.originalText = btn.innerHTML;
      }
      btn.classList.add('is-loading');
      btn.disabled = true;
      if (loadingText) {
        btn.innerHTML = `<span class="btn-label">${escapeHtml(loadingText)}</span>`;
      }
    } else {
      btn.classList.remove('is-loading');
      btn.disabled = false;
      if (btn.dataset.originalText) {
        btn.innerHTML = btn.dataset.originalText;
        delete btn.dataset.originalText;
      }
    }
  }

  function withButtonLoading(btn, loadingText, fn) {
    setButtonLoading(btn, true, loadingText);
    return Promise.resolve()
      .then(fn)
      .finally(() => setButtonLoading(btn, false));
  }

  // ---------------------------
  // Header / account rendering
  // ---------------------------
  function renderHeader() {
    const pill = $('wallet-pill');
    const statusLabel = $('wallet-status-label');
    const addrEl = $('wallet-address');
    const connectBtn = $('btn-connect');
    const networkBanner = $('network-banner');
    const bannerDetail = $('network-banner-detail');

    const connected = isConnected();
    const correct = !!state.user.isCorrectNetwork;

    if (pill) {
      pill.classList.toggle('is-connected', connected && correct);
      pill.classList.toggle('is-wrong', connected && !correct);
      pill.classList.toggle('is-disconnected', !connected);
    }

    if (statusLabel) {
      if (!connected) statusLabel.textContent = 'Не подключено';
      else if (!correct) statusLabel.textContent = 'Неверная сеть';
      else if (state.user.isFounder) statusLabel.textContent = 'Учредитель';
      else statusLabel.textContent = 'Наблюдатель';
    }

    if (addrEl) {
      addrEl.textContent = connected ? shortAddr(state.user.address) : 'Кошелёк не подключён';
      addrEl.title = connected ? state.user.address : '';
    }

    if (connectBtn) {
      const label = connectBtn.querySelector('.btn-label');
      if (label) {
        label.textContent = connected ? 'Обновить подключение' : 'Подключить MetaMask';
      }
    }

    if (networkBanner) {
      const show = connected && !correct;
      networkBanner.classList.toggle('hidden', !show);
      if (show && bannerDetail) {
        const chain = toNum(state.user.chainId, 0);
        bannerDetail.textContent = chain
          ? `Текущая сеть (chainId: ${chain}) не совпадает с сетью контракта. Переключите сеть для работы с DAO.`
          : 'Подключённая сеть не совпадает с сетью контракта.';
      }
    }

    const roleBadge = $('badge-role');
    if (roleBadge) {
      if (connected && state.user.isFounder) {
        roleBadge.textContent = 'Учредитель';
        roleBadge.className = 'badge badge-founder';
      } else if (connected) {
        roleBadge.textContent = 'Наблюдатель';
        roleBadge.className = 'badge badge-observer';
      } else {
        roleBadge.textContent = 'Наблюдатель';
        roleBadge.className = 'badge badge-neutral';
      }
    }

    setText('stat-votes', connected ? formatVotes(state.user.votes) : '—');
    setText('stat-votes-hint', connected
      ? (state.user.isFounder ? 'ваш вес в голосованиях' : 'вы не являетесь учредителем')
      : 'подключите кошелёк');

    setText('stat-share', connected ? formatPercent(state.user.sharePercent) : '—');
    setText('stat-share-hint', 'от общего числа голосов');

    const total = toNum(state.dao.totalVotes, toNum(state.user.totalVotes, 0));
    setText('stat-total', total > 0 ? formatVotes(total) : (connected ? formatVotes(state.user.totalVotes) : '—'));
    setText('stat-founders-count', `учредителей: ${toNum(state.dao.foundersCount, state.founders.length)}`);

    const footerNetwork = $('footer-network');
    if (footerNetwork) {
      if (!connected) {
        footerNetwork.textContent = 'Сеть: не подключена';
      } else if (toNum(state.user.chainId, 0) === 11155111) {
        footerNetwork.textContent = 'Сеть: Sepolia (11155111)';
      } else if (toNum(state.user.chainId, 0)) {
        footerNetwork.textContent = `Сеть: chainId ${state.user.chainId}${state.user.isCorrectNetwork ? '' : ' (не та сеть)'}`;
      } else {
        footerNetwork.textContent = 'Сеть: —';
      }
    }
  }

  function renderFormNotes() {
    const proposalNote = $('proposal-form-note');
    const transferNote = $('transfer-form-note');
    const transferHint = $('transfer-amount-hint');

    const connected = isConnected();
    const founder = connected && state.user.isFounder;
    const correct = !connected || state.user.isCorrectNetwork;

    if (proposalNote) {
      if (!connected) {
        proposalNote.textContent = 'Для создания голосования подключите кошелёк учредителя.';
        proposalNote.className = 'form-note';
      } else if (!correct) {
        proposalNote.textContent = 'Переключите сеть, чтобы создавать голосования.';
        proposalNote.className = 'form-note note-warn';
      } else if (!founder) {
        proposalNote.textContent = 'Создавать голосования могут только действующие учредители.';
        proposalNote.className = 'form-note note-warn';
      } else {
        proposalNote.textContent = 'Вы можете создать голосование. Дедлайн задаётся датой и временем.';
        proposalNote.className = 'form-note note-ok';
      }
    }

    if (transferNote) {
      if (!connected) {
        transferNote.textContent = 'Для создания заявки подключите кошелёк учредителя.';
        transferNote.className = 'form-note';
      } else if (!correct) {
        transferNote.textContent = 'Переключите сеть, чтобы создать заявку на передачу голосов.';
        transferNote.className = 'form-note note-warn';
      } else if (!founder) {
        transferNote.textContent = 'Создавать заявки на передачу могут только действующие учредители.';
        transferNote.className = 'form-note note-warn';
      } else {
        transferNote.textContent = 'Заявка исполнится автоматически после одобрения строго более 50% голосов.';
        transferNote.className = 'form-note note-ok';
      }
    }

    if (transferHint) {
      transferHint.textContent = founder
        ? `Доступно для передачи: ${formatVotes(state.user.votes)} голос(ов).`
        : 'Доступно для передачи: — (нужен кошелёк учредителя).';
    }
  }

  // ---------------------------
  // Founders rendering
  // ---------------------------
  function renderFounders() {
    const tbody = $('founders-tbody');
    if (!tbody) return;

    const list = Array.isArray(state.founders) ? state.founders : [];
    setText('founders-meta', `${list.length} учредител${pluralRu(list.length, 'ь', 'я', 'ей')}`);

    if (list.length === 0) {
      tbody.innerHTML = `
        <tr class="empty-row"><td colspan="5">
          <div class="empty-state">
            <span class="empty-icon" aria-hidden="true">◎</span>
            <span>Учредители не найдены. Проверьте подключение к контракту.</span>
          </div>
        </td></tr>`;
      return;
    }

    tbody.innerHTML = list.map((f, index) => {
      const addr = String(f.address || '');
      const votes = toNum(f.votes, 0);
      const share = toNum(f.sharePercent, 0);
      const isMe = isConnected() && addr.toLowerCase() === String(state.user.address).toLowerCase();
      const shareWidth = Math.max(0, Math.min(100, share));

      return `
        <tr>
          <td class="col-num">${index + 1}</td>
          <td>
            <div class="addr-cell" title="${escapeHtml(addr)}">
              ${escapeHtml(shortAddr(addr))}
              ${isMe ? '<span class="badge badge-you">вы</span>' : ''}
            </div>
            <div class="small muted mono" style="margin-top:4px; word-break:break-all;">${escapeHtml(addr)}</div>
          </td>
          <td class="col-votes"><strong>${escapeHtml(formatVotes(votes))}</strong></td>
          <td class="col-share">${escapeHtml(formatPercent(share))}</td>
          <td class="col-bar">
            <div class="share-bar-wrap">
              <div class="share-bar" aria-hidden="true">
                <div class="share-bar-fill" style="width:${shareWidth.toFixed(2)}%"></div>
              </div>
              <span class="share-bar-label">${escapeHtml(formatPercent(share))}</span>
            </div>
          </td>
        </tr>`;
    }).join('');
  }

  function pluralRu(n, one, few, many) {
    const mod10 = n % 10;
    const mod100 = n % 100;
    if (mod10 === 1 && mod100 !== 11) return one;
    if (mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14)) return few;
    return many;
  }

  // ---------------------------
  // Proposals rendering
  // ---------------------------
  function renderProposals() {
    const container = $('proposals-list');
    if (!container) return;

    const list = Array.isArray(state.proposals) ? [...state.proposals] : [];
    setText('proposals-meta', `${list.length} голосовани${pluralRu(list.length, 'е', 'я', 'й')}`);

    if (list.length === 0) {
      container.innerHTML = `
        <div class="empty-state empty-state-block">
          <span class="empty-icon" aria-hidden="true">🗳</span>
          <span>Голосований пока нет.</span>
          <span class="small muted">Создайте первое предложение, если вы учредитель.</span>
        </div>`;
      return;
    }

    // Sort: active first, then by deadline desc / id desc
    list.sort((a, b) => {
      const aActive = !!a.isActive;
      const bActive = !!b.isActive;
      if (aActive !== bActive) return aActive ? -1 : 1;
      const ad = toNum(a.deadline, 0);
      const bd = toNum(b.deadline, 0);
      if (bd !== ad) return bd - ad;
      return toNum(b.id, 0) - toNum(a.id, 0);
    });

    container.innerHTML = list.map((p) => renderProposalCard(p)).join('');
  }

  function renderProposalCard(p) {
    const id = toNum(p.id, 0);
    const title = String(p.title || 'Без названия');
    const options = Array.isArray(p.options) ? p.options : [];
    const voteCounts = Array.isArray(p.voteCounts) ? p.voteCounts : [];
    const optionPercents = Array.isArray(p.optionPercents) ? p.optionPercents : [];
    const totalVotesCast = toNum(p.totalVotesCast, 0);
    const votersCount = toNum(p.votersCount, 0);
    const deadline = toNum(p.deadline, 0);
    const isActive = !!p.isActive;
    const isFinalized = !!p.isFinalized;
    const winningOptionIndex = (p.winningOptionIndex === null || p.winningOptionIndex === undefined)
      ? null : toNum(p.winningOptionIndex, -1);
    const userHasVoted = !!p.userHasVoted;
    const userVoteOptionIndex = (p.userVoteOptionIndex === null || p.userVoteOptionIndex === undefined)
      ? null : toNum(p.userVoteOptionIndex, -1);

    const now = nowSec();
    const secondsLeft = deadline - now;
    const endedByTime = deadline > 0 && secondsLeft <= 0;

    let statusBadge = '';
    if (isActive) {
      statusBadge = '<span class="badge badge-active">Активно</span>';
    } else if (isFinalized) {
      statusBadge = '<span class="badge badge-finalized">Завершено</span>';
    } else {
      statusBadge = '<span class="badge badge-pending">Ожидает финализации</span>';
    }

    const canVote = isConnected() && state.user.isFounder && state.user.isCorrectNetwork && isActive && !userHasVoted;
    const canFinalize = isConnected() && state.user.isCorrectNetwork && !isActive && !isFinalized && endedByTime;

    const deadlineText = formatDateTime(deadline);
    let timeText = '';
    if (isActive) {
      timeText = secondsLeft > 0
        ? `Осталось: ${formatDuration(secondsLeft)}`
        : 'Время истекло (ожидается финализация)';
    } else {
      timeText = isFinalized ? 'Итоги подведены' : (endedByTime ? 'Дедлайн наступил' : 'Голосование закрыто');
    }

    const winnerName = (winningOptionIndex !== null && winningOptionIndex >= 0 && options[winningOptionIndex] !== undefined)
      ? String(options[winningOptionIndex])
      : null;

    const optionsHtml = options.map((opt, idx) => {
      const name = String(opt ?? `Вариант ${idx + 1}`);
      const count = toNum(voteCounts[idx], 0);
      const pct = toNum(optionPercents[idx], 0);
      const isWinner = isFinalized && winningOptionIndex === idx;
      const isUserChoice = userHasVoted && userVoteOptionIndex === idx;
      const pctWidth = Math.max(0, Math.min(100, pct));
      const showVoteBtn = canVote;
      const isPendingVote = state.pendingVotes.has(id);

      return `
        <div class="proposal-option ${isWinner ? 'is-winner' : ''}">
          <div class="option-head">
            <div class="option-name">
              ${escapeHtml(name)}
              ${isWinner ? '<span class="winner-mark">Победитель</span>' : ''}
              ${isUserChoice ? '<span class="badge badge-you" style="margin-left:8px;">ваш выбор</span>' : ''}
            </div>
            <div class="option-stats">
              <strong>${escapeHtml(formatPercent(pct))}</strong>
              <span class="muted"> · ${escapeHtml(formatVotes(count))} голос(ов)</span>
            </div>
          </div>
          <div class="progress-track" aria-hidden="true">
            <div class="progress-fill ${isWinner ? 'is-winner' : ''}" style="width:${pctWidth.toFixed(2)}%"></div>
          </div>
          ${showVoteBtn ? `
            <div class="option-vote-action">
              <button type="button" class="btn btn-ghost btn-sm btn-vote" data-action="vote" data-proposal-id="${id}" data-option-index="${idx}" ${isPendingVote ? 'disabled' : ''}>
                ${isPendingVote ? '<span class="spinner-inline"></span>' : ''}Голосовать за этот вариант
              </button>
            </div>
          ` : ''}
        </div>`;
    }).join('');

    const userVoteNote = userHasVoted
      ? `<span class="user-vote-note">Ваш голос учтён${userVoteOptionIndex !== null && options[userVoteOptionIndex] !== undefined ? `: «${escapeHtml(String(options[userVoteOptionIndex]))}»` : ''}</span>`
      : '';

    const finalizeBtn = canFinalize
      ? `<button type="button" class="btn btn-light btn-sm" data-action="finalize-proposal" data-proposal-id="${id}">Зафиксировать итог</button>`
      : '';

    return `
      <article class="proposal-card ${isFinalized ? 'is-finalized' : ''}" data-proposal-id="${id}">
        <div class="card-top">
          <div class="card-top-left">
            <span class="card-id">Голосование #${id}</span>
            <h4 class="proposal-title">${escapeHtml(title)}</h4>
            <div class="card-meta-line">
              <span>Создатель: <span class="mono" title="${escapeHtml(String(p.creator || ''))}">${escapeHtml(shortAddr(String(p.creator || '')))}</span></span>
              <span class="meta-dot" aria-hidden="true">•</span>
              <span>Дедлайн: ${escapeHtml(deadlineText)}</span>
            </div>
          </div>
          <div class="card-top-right">
            ${statusBadge}
          </div>
        </div>

        <div class="proposal-options">
          ${optionsHtml || '<div class="muted small">Нет вариантов.</div>'}
        </div>

        <div class="proposal-footer">
          <div class="proposal-footer-left">
            <span>${escapeHtml(timeText)}</span>
            <span class="meta-dot" aria-hidden="true">•</span>
            <span>Проголосовало: <strong>${votersCount}</strong> учред.</span>
            <span class="meta-dot" aria-hidden="true">•</span>
            <span>Учтено голосов: <strong>${escapeHtml(formatVotes(totalVotesCast))}</strong></span>
            ${winnerName ? `<span class="meta-dot" aria-hidden="true">•</span><span>Итог: <strong>${escapeHtml(winnerName)}</strong></span>` : ''}
            ${isFinalized && !winnerName ? `<span class="meta-dot" aria-hidden="true">•</span><span>Итог: нет голосов</span>` : ''}
          </div>
          <div class="proposal-footer-right">
            ${userVoteNote}
            ${finalizeBtn}
          </div>
        </div>
      </article>`;
  }

  // ---------------------------
  // Transfer requests rendering
  // ---------------------------
  function renderTransfers() {
    const container = $('transfers-list');
    if (!container) return;

    const list = Array.isArray(state.transfers) ? [...state.transfers] : [];
    setText('transfers-meta', `${list.length} заяв${pluralRu(list.length, 'ка', 'ки', 'ок')}`);

    if (list.length === 0) {
      container.innerHTML = `
        <div class="empty-state empty-state-block">
          <span class="empty-icon" aria-hidden="true">⇄</span>
          <span>Заявок на передачу голосов пока нет.</span>
          <span class="small muted">Учредитель может создать заявку на передачу части или всех своих голосов.</span>
        </div>`;
      return;
    }

    list.sort((a, b) => {
      const ae = !!a.isExecuted;
      const be = !!b.isExecuted;
      if (ae !== be) return ae ? 1 : -1;
      return toNum(b.id, 0) - toNum(a.id, 0);
    });

    container.innerHTML = list.map((t) => renderTransferCard(t)).join('');
  }

  function renderTransferCard(t) {
    const id = toNum(t.id, 0);
    const from = String(t.from || '');
    const to = String(t.to || '');
    const amount = toNum(t.amount, 0);
    const approvalVotes = toNum(t.approvalVotes, 0);
    const approversCount = toNum(t.approversCount, 0);
    const requiredVotes = toNum(t.requiredVotes, 0);
    const approvalPercent = toNum(t.approvalPercent, 0);
    const isExecuted = !!t.isExecuted;
    const userHasApproved = !!t.userHasApproved;
    const isCreator = !!t.isCreator;
    const canApprove = !!t.canApprove && isConnected() && state.user.isCorrectNetwork;

    const totalVotes = toNum(state.dao.totalVotes, toNum(state.user.totalVotes, 0));
    const pctWidth = Math.max(0, Math.min(100, approvalPercent));
    const thresholdPct = totalVotes > 0 ? (50) : 50; // marker at 50% of total pool
    const isPending = !isExecuted;
    const isApprovePending = state.pendingApprovals.has(id);

    const statusBadge = isExecuted
      ? '<span class="badge badge-executed">Исполнено</span>'
      : '<span class="badge badge-pending">Ожидает одобрений</span>';

    const fromIsMe = isConnected() && from.toLowerCase() === String(state.user.address).toLowerCase();
    const toIsMe = isConnected() && to.toLowerCase() === String(state.user.address).toLowerCase();

    const approveBtn = (!isExecuted)
      ? `<button type="button" class="btn btn-primary btn-sm" data-action="approve-transfer" data-request-id="${id}" ${(!canApprove || isApprovePending) ? 'disabled' : ''}>
          ${isApprovePending ? '<span class="spinner-inline"></span>' : ''}${userHasApproved ? 'Вы уже одобрили' : 'Подтвердить передачу'}
        </button>`
      : '';

    const approveHint = (!isExecuted && isConnected() && !state.user.isFounder)
      ? '<span class="small muted">Только учредитель может одобрить.</span>'
      : (!isExecuted && isConnected() && !state.user.isCorrectNetwork)
        ? '<span class="small muted">Переключите сеть для одобрения.</span>'
        : '';

    return `
      <article class="transfer-card" data-request-id="${id}">
        <div class="card-top">
          <div class="card-top-left">
            <span class="card-id">Заявка #${id}</span>
            <h4 class="proposal-title">Передача голосов</h4>
            <div class="card-meta-line">
              <span>Создатель: <span class="mono" title="${escapeHtml(from)}">${escapeHtml(shortAddr(from))}</span>${isCreator ? ' (вы)' : ''}</span>
            </div>
          </div>
          <div class="card-top-right">
            ${statusBadge}
          </div>
        </div>

        <div class="transfer-main">
          <div class="transfer-party">
            <span class="transfer-party-label">От кого</span>
            <span class="transfer-party-addr" title="${escapeHtml(from)}">
              ${escapeHtml(shortAddr(from))}
              ${fromIsMe ? '<span class="badge badge-you">вы</span>' : ''}
            </span>
            <div class="small muted mono" style="margin-top:4px; word-break:break-all;">${escapeHtml(from)}</div>
          </div>

          <div class="transfer-arrow" aria-hidden="true">
            <div class="transfer-amount-pill">${escapeHtml(formatVotes(amount))} голос(ов)</div>
            <div class="transfer-arrow-icon">→</div>
          </div>

          <div class="transfer-party">
            <span class="transfer-party-label">Кому</span>
            <span class="transfer-party-addr" title="${escapeHtml(to)}">
              ${escapeHtml(shortAddr(to))}
              ${toIsMe ? '<span class="badge badge-you">вы</span>' : ''}
            </span>
            <div class="small muted mono" style="margin-top:4px; word-break:break-all;">${escapeHtml(to)}</div>
          </div>
        </div>

        <div class="approval-block">
          <div class="approval-head">
            <span class="approval-title">Одобрение учредителей</span>
            <span class="approval-stats">
              <strong>${escapeHtml(formatVotes(approvalVotes))}</strong> из <strong>${escapeHtml(formatVotes(totalVotes || requiredVotes || 0))}</strong> голосов
              · ${escapeHtml(formatPercent(approvalPercent))}
            </span>
          </div>
          <div class="approval-track" aria-label="Прогресс одобрения">
            <div class="approval-fill ${isExecuted ? 'is-executed' : (isPending ? 'is-pending' : '')}" style="width:${pctWidth.toFixed(2)}%"></div>
            <div class="threshold-marker" style="left:${thresholdPct}%" title="Порог: строго более 50%"></div>
          </div>
          <div class="approval-scale">
            <span>0%</span>
            <span class="threshold-label">порог: &gt; 50%</span>
            <span>100%</span>
          </div>
        </div>

        <div class="transfer-footer">
          <div class="transfer-footer-left">
            <span>Одобрило учредителей: <strong>${approversCount}</strong></span>
            <span class="meta-dot" aria-hidden="true">•</span>
            <span>Нужно голосов ( &gt; 50% ): <strong>${escapeHtml(formatVotes(requiredVotes))}</strong></span>
            ${userHasApproved && !isExecuted ? `<span class="meta-dot" aria-hidden="true">•</span><span class="user-vote-note">Вы одобрили</span>` : ''}
          </div>
          <div class="transfer-footer-right">
            ${approveHint}
            ${approveBtn}
          </div>
        </div>
      </article>`;
  }

  // ---------------------------
  // Data loading
  // ---------------------------
  async function loadAll(options) {
    const opts = options || {};
    const silent = !!opts.silent;

    if (!state.service) return;

    try {
      // Load independent data in parallel.
      const [daoInfo, founders, proposals, transfers] = await Promise.all([
        state.service.getDAOInfo(),
        state.service.getFoundersList(),
        state.service.getProposals(),
        state.service.getTransferRequests(),
      ]);

      state.dao = daoInfo || state.dao;
      state.founders = Array.isArray(founders) ? founders : [];
      state.proposals = Array.isArray(proposals) ? proposals : [];
      state.transfers = Array.isArray(transfers) ? transfers : [];

      // If connected, refresh user state too (votes/share may change after transfers).
      if (isConnected() && typeof state.service.getUserState === 'function') {
        try {
          const freshUser = await state.service.getUserState();
          if (freshUser && freshUser.isConnected) {
            state.user = { ...state.user, ...freshUser };
          }
        } catch (e) {
          // Non-fatal: keep previous user state.
          console.warn('getUserState failed:', e);
        }
      }

      renderHeader();
      renderFormNotes();
      renderFounders();
      renderProposals();
      renderTransfers();
    } catch (err) {
      console.error('loadAll failed:', err);
      if (!silent) {
        const e = normalizeError(err);
        // NETWORK_MISMATCH is expected when wallet is connected to a different chain:
        // the UI already shows the network banner/switch action.
        if (e.code !== 'NETWORK_MISMATCH') {
          toastError(err, 'Не удалось загрузить данные');
        }
      }
      // Render what we can
      renderHeader();
      renderFormNotes();
      renderFounders();
      renderProposals();
      renderTransfers();
    }
  }

  async function refreshAll(options) {
    return loadAll(options);
  }

  // ---------------------------
  // Actions
  // ---------------------------
  async function handleConnect() {
    if (!state.service) return;
    const btn = $('btn-connect');
    try {
      setButtonLoading(btn, true, 'Подключение...');
      const user = await state.service.connectWallet();
      state.user = { ...state.user, ...user, isConnected: true };
      renderHeader();
      renderFormNotes();
      await loadAll({ silent: true });
      toastSuccess('Кошелёк подключён', `Адрес: ${shortAddr(state.user.address)}`);
    } catch (err) {
      console.error('connect failed:', err);
      toastError(err, 'Не удалось подключить кошелёк');
      renderHeader();
      renderFormNotes();
    } finally {
      setButtonLoading(btn, false);
    }
  }

  async function handleSwitchNetwork() {
    if (!state.service || typeof state.service.ensureCorrectNetwork !== 'function') return;
    const btn = $('btn-switch-network');
    try {
      setButtonLoading(btn, true, 'Переключение...');
      const ok = await state.service.ensureCorrectNetwork();
      if (ok) {
        // Refresh user state / chain
        if (typeof state.service.getUserState === 'function') {
          try {
            const u = await state.service.getUserState();
            if (u) state.user = { ...state.user, ...u };
          } catch (_) { /* ignore */ }
        }
        renderHeader();
        renderFormNotes();
        await loadAll({ silent: true });
        toastSuccess('Сеть переключена', 'Активна корректная сеть.');
      }
    } catch (err) {
      console.error('switch network failed:', err);
      toastError(err, 'Не удалось переключить сеть');
    } finally {
      setButtonLoading(btn, false);
    }
  }

  function readProposalForm() {
    const titleInput = $('proposal-title');
    const deadlineInput = $('proposal-deadline');
    const optionsContainer = $('proposal-options');

    const title = String(titleInput ? titleInput.value : '').trim();
    const deadlineRaw = deadlineInput ? deadlineInput.value : '';
    const optionInputs = optionsContainer
      ? Array.from(optionsContainer.querySelectorAll('input[name="option"]'))
      : [];
    const options = optionInputs.map((i) => String(i.value || '').trim()).filter((v) => v.length > 0);

    let deadlineUnix = NaN;
    if (deadlineRaw) {
      // datetime-local is interpreted as local time by the browser.
      const ms = new Date(deadlineRaw).getTime();
      if (Number.isFinite(ms)) {
        deadlineUnix = Math.floor(ms / 1000);
      }
    }

    return { title, options, deadlineUnix, deadlineRaw };
  }

  async function handleCreateProposal(event) {
    event.preventDefault();
    if (!state.service) return;

    const { title, options, deadlineUnix, deadlineRaw } = readProposalForm();

    if (!isConnected()) {
      toastWarn('Нужен кошелёк', 'Подключите MetaMask, чтобы создать голосование.');
      return;
    }
    if (!state.user.isCorrectNetwork) {
      toastWarn('Неверная сеть', 'Переключите сеть на нужную перед созданием голосования.');
      return;
    }
    if (!state.user.isFounder) {
      toastWarn('Недостаточно прав', 'Создавать голосования могут только действующие учредители.');
      return;
    }
    if (!title) {
      toastWarn('Проверьте форму', 'Введите заголовок голосования.');
      return;
    }
    if (options.length < 2) {
      toastWarn('Проверьте форму', 'Нужно минимум 2 непустых варианта ответа.');
      return;
    }
    if (!deadlineRaw || !Number.isFinite(deadlineUnix)) {
      toastWarn('Проверьте форму', 'Укажите корректную дату и время окончания.');
      return;
    }
    if (deadlineUnix <= Math.floor(Date.now() / 1000)) {
      toastWarn('Проверьте форму', 'Дедлайн должен быть в будущем.');
      return;
    }

    const btn = $('btn-create-proposal');
    try {
      setButtonLoading(btn, true, 'Отправка...');
      const txHash = await state.service.createProposal(title, options, deadlineUnix);
      toastSuccess('Голосование создано', 'Транзакция отправлена.', txHash);
      resetProposalForm();
      await loadAll({ silent: true });
    } catch (err) {
      console.error('createProposal failed:', err);
      toastError(err, 'Не удалось создать голосование');
    } finally {
      setButtonLoading(btn, false);
    }
  }

  function resetProposalForm() {
    const form = $('form-create-proposal');
    if (form) form.reset();
    const container = $('proposal-options');
    if (container) {
      container.innerHTML = `
        <div class="option-row" data-option-row>
          <input class="input" type="text" name="option" placeholder="Вариант 1" maxlength="120" required>
          <button type="button" class="btn-icon-only btn-remove-option" data-remove-option aria-label="Удалить вариант" title="Удалить вариант" disabled>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M6 6L18 18M18 6L6 18" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
          </button>
        </div>
        <div class="option-row" data-option-row>
          <input class="input" type="text" name="option" placeholder="Вариант 2" maxlength="120" required>
          <button type="button" class="btn-icon-only btn-remove-option" data-remove-option aria-label="Удалить вариант" title="Удалить вариант" disabled>
            <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M6 6L18 18M18 6L6 18" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
          </button>
        </div>`;
      syncOptionRemoveButtons();
    }
  }

  function addOptionRow() {
    const container = $('proposal-options');
    if (!container) return;
    const rows = container.querySelectorAll('[data-option-row]');
    const nextIndex = rows.length + 1;
    const row = document.createElement('div');
    row.className = 'option-row';
    row.setAttribute('data-option-row', '');
    row.innerHTML = `
      <input class="input" type="text" name="option" placeholder="Вариант ${nextIndex}" maxlength="120" required>
      <button type="button" class="btn-icon-only btn-remove-option" data-remove-option aria-label="Удалить вариант" title="Удалить вариант">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none"><path d="M6 6L18 18M18 6L6 18" stroke="currentColor" stroke-width="1.6" stroke-linecap="round"/></svg>
      </button>
    `;
    container.appendChild(row);
    syncOptionRemoveButtons();
    const input = row.querySelector('input');
    if (input) input.focus();
  }

  function syncOptionRemoveButtons() {
    const container = $('proposal-options');
    if (!container) return;
    const rows = Array.from(container.querySelectorAll('[data-option-row]'));
    rows.forEach((row) => {
      const btn = row.querySelector('[data-remove-option]');
      if (btn) btn.disabled = rows.length <= 2;
    });
  }

  async function handleCreateTransfer(event) {
    event.preventDefault();
    if (!state.service) return;

    const toInput = $('transfer-to');
    const amountInput = $('transfer-amount');
    const to = String(toInput ? toInput.value : '').trim();
    const amountRaw = String(amountInput ? amountInput.value : '').trim();
    const amount = Number(amountRaw);

    if (!isConnected()) {
      toastWarn('Нужен кошелёк', 'Подключите MetaMask, чтобы создать заявку.');
      return;
    }
    if (!state.user.isCorrectNetwork) {
      toastWarn('Неверная сеть', 'Переключите сеть на нужную перед созданием заявки.');
      return;
    }
    if (!state.user.isFounder) {
      toastWarn('Недостаточно прав', 'Создавать заявки могут только действующие учредители.');
      return;
    }
    if (!/^0x[a-fA-F0-9]{40}$/.test(to)) {
      toastWarn('Проверьте форму', 'Введите корректный адрес получателя (0x + 40 hex-символов).');
      return;
    }
    if (isConnected() && to.toLowerCase() === String(state.user.address).toLowerCase()) {
      toastWarn('Проверьте форму', 'Нельзя передать голоса самому себе.');
      return;
    }
    if (!Number.isFinite(amount) || !Number.isInteger(amount) || amount <= 0) {
      toastWarn('Проверьте форму', 'Количество голосов должно быть целым числом больше 0.');
      return;
    }
    if (amount > toNum(state.user.votes, 0)) {
      toastWarn('Проверьте форму', `Недостаточно голосов. Доступно: ${formatVotes(state.user.votes)}.`);
      return;
    }

    const btn = $('btn-create-transfer');
    try {
      setButtonLoading(btn, true, 'Отправка...');
      const txHash = await state.service.createTransferRequest(to, amount);
      toastSuccess('Заявка создана', 'Заявка на передачу голосов отправлена.', txHash);
      const form = $('form-create-transfer');
      if (form) form.reset();
      await loadAll({ silent: true });
    } catch (err) {
      console.error('createTransferRequest failed:', err);
      toastError(err, 'Не удалось создать заявку');
    } finally {
      setButtonLoading(btn, false);
    }
  }

  async function handleVote(proposalId, optionIndex, triggerBtn) {
    if (!state.service) return;
    if (!isConnected()) {
      toastWarn('Нужен кошелёк', 'Подключите кошелёк, чтобы голосовать.');
      return;
    }
    if (!state.user.isCorrectNetwork) {
      toastWarn('Неверная сеть', 'Переключите сеть, чтобы голосовать.');
      return;
    }
    if (!state.user.isFounder) {
      toastWarn('Недостаточно прав', 'Голосовать могут только действующие учредители.');
      return;
    }

    const pid = toNum(proposalId, -1);
    const opt = toNum(optionIndex, -1);
    if (pid < 0 || opt < 0) return;

    state.pendingVotes.add(pid);
    renderProposals();
    try {
      if (triggerBtn) setButtonLoading(triggerBtn, true, 'Отправка...');
      const txHash = await state.service.castVote(pid, opt);
      toastSuccess('Голос принят', `Ваш голос по предложению #${pid} отправлен.`, txHash);
      await loadAll({ silent: true });
    } catch (err) {
      console.error('castVote failed:', err);
      toastError(err, 'Не удалось проголосовать');
    } finally {
      state.pendingVotes.delete(pid);
      if (triggerBtn) setButtonLoading(triggerBtn, false);
      renderProposals();
    }
  }

  async function handleApproveTransfer(requestId, triggerBtn) {
    if (!state.service) return;
    if (!isConnected()) {
      toastWarn('Нужен кошелёк', 'Подключите кошелёк, чтобы одобрить заявку.');
      return;
    }
    if (!state.user.isCorrectNetwork) {
      toastWarn('Неверная сеть', 'Переключите сеть, чтобы одобрить заявку.');
      return;
    }
    if (!state.user.isFounder) {
      toastWarn('Недостаточно прав', 'Одобрять заявки могут только действующие учредители.');
      return;
    }

    const rid = toNum(requestId, -1);
    if (rid < 0) return;

    state.pendingApprovals.add(rid);
    renderTransfers();
    try {
      if (triggerBtn) setButtonLoading(triggerBtn, true, 'Отправка...');
      const txHash = await state.service.approveTransferRequest(rid);
      toastSuccess('Одобрение отправлено', `Одобрение заявки #${rid} отправлено.`, txHash);
      await loadAll({ silent: true });
    } catch (err) {
      console.error('approveTransferRequest failed:', err);
      toastError(err, 'Не удалось одобрить заявку');
    } finally {
      state.pendingApprovals.delete(rid);
      if (triggerBtn) setButtonLoading(triggerBtn, false);
      renderTransfers();
    }
  }

  async function handleFinalizeProposal(proposalId, triggerBtn) {
    if (!state.service || typeof state.service.finalizeProposal !== 'function') return;
    const pid = toNum(proposalId, -1);
    if (pid < 0) return;

    try {
      if (triggerBtn) setButtonLoading(triggerBtn, true, 'Отправка...');
      const txHash = await state.service.finalizeProposal(pid);
      toastSuccess('Итог зафиксирован', `Голосование #${pid} финализировано.`, txHash);
      await loadAll({ silent: true });
    } catch (err) {
      console.error('finalizeProposal failed:', err);
      toastError(err, 'Не удалось финализировать голосование');
    } finally {
      if (triggerBtn) setButtonLoading(triggerBtn, false);
    }
  }

  // ---------------------------
  // Events / wiring
  // ---------------------------
  function bindEvents() {
    const connectBtn = $('btn-connect');
    if (connectBtn) connectBtn.addEventListener('click', handleConnect);

    const switchBtn = $('btn-switch-network');
    if (switchBtn) switchBtn.addEventListener('click', handleSwitchNetwork);

    const proposalForm = $('form-create-proposal');
    if (proposalForm) proposalForm.addEventListener('submit', handleCreateProposal);

    const transferForm = $('form-create-transfer');
    if (transferForm) transferForm.addEventListener('submit', handleCreateTransfer);

    const addOptionBtn = $('btn-add-option');
    if (addOptionBtn) addOptionBtn.addEventListener('click', addOptionRow);

    const optionsContainer = $('proposal-options');
    if (optionsContainer) {
      optionsContainer.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-remove-option]');
        if (!btn) return;
        const rows = optionsContainer.querySelectorAll('[data-option-row]');
        if (rows.length <= 2) return;
        const row = btn.closest('[data-option-row]');
        if (row) row.remove();
        // Re-number placeholders lightly
        Array.from(optionsContainer.querySelectorAll('[data-option-row]')).forEach((r, idx) => {
          const input = r.querySelector('input[name="option"]');
          if (input && !input.value) input.placeholder = `Вариант ${idx + 1}`;
        });
        syncOptionRemoveButtons();
      });
    }

    const refreshProposals = $('btn-refresh-proposals');
    if (refreshProposals) refreshProposals.addEventListener('click', () => {
      withButtonLoading(refreshProposals, 'Обновление...', () => loadAll({ silent: false })).catch(() => {});
    });

    const refreshTransfers = $('btn-refresh-transfers');
    if (refreshTransfers) refreshTransfers.addEventListener('click', () => {
      withButtonLoading(refreshTransfers, 'Обновление...', () => loadAll({ silent: false })).catch(() => {});
    });

    // Delegation for proposal actions
    const proposalsList = $('proposals-list');
    if (proposalsList) {
      proposalsList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const action = btn.getAttribute('data-action');
        if (action === 'vote') {
          const proposalId = btn.getAttribute('data-proposal-id');
          const optionIndex = btn.getAttribute('data-option-index');
          handleVote(proposalId, optionIndex, btn);
        } else if (action === 'finalize-proposal') {
          const proposalId = btn.getAttribute('data-proposal-id');
          handleFinalizeProposal(proposalId, btn);
        }
      });
    }

    // Delegation for transfer actions
    const transfersList = $('transfers-list');
    if (transfersList) {
      transfersList.addEventListener('click', (e) => {
        const btn = e.target.closest('[data-action]');
        if (!btn) return;
        const action = btn.getAttribute('data-action');
        if (action === 'approve-transfer') {
          const requestId = btn.getAttribute('data-request-id');
          handleApproveTransfer(requestId, btn);
        }
      });
    }
  }

  function subscribeToServiceEvents() {
    if (!state.service) return;

    if (typeof state.service.onAccountChanged === 'function') {
      state.service.onAccountChanged((user) => {
        state.user = { ...state.user, ...user, isConnected: !!(user && (user.isConnected || user.address)) };
        renderHeader();
        renderFormNotes();
        // Reload data for new account context
        loadAll({ silent: true });
      });
    }

    if (typeof state.service.onChainChanged === 'function') {
      state.service.onChainChanged((info) => {
        const chainId = info ? toNum(info.chainId, state.user.chainId) : state.user.chainId;
        const isCorrectNetwork = info ? !!info.isCorrectNetwork : state.user.isCorrectNetwork;
        state.user = { ...state.user, chainId, isCorrectNetwork };
        renderHeader();
        renderFormNotes();
        loadAll({ silent: true });
      });
    }

    if (typeof state.service.subscribeToEvents === 'function') {
      state.service.subscribeToEvents((evt) => {
        // Service already debounces; we still coalesce UI refreshes.
        scheduleRefresh(evt && evt.type ? evt.type : 'event');
      });
    }
  }

  function startClock() {
    // Update countdowns for active proposals every 30s.
    clearInterval(state.clockTimer);
    state.clockTimer = setInterval(() => {
      const hasActive = (state.proposals || []).some((p) => p && p.isActive);
      if (hasActive) {
        renderProposals();
      }
    }, 30000);
  }

  function setDefaultDeadline() {
    const input = $('proposal-deadline');
    if (!input || input.value) return;
    // Default: +24 hours, rounded to next 5 minutes.
    const d = new Date(Date.now() + 24 * 60 * 60 * 1000);
    d.setSeconds(0, 0);
    const m = d.getMinutes();
    d.setMinutes(m + (5 - (m % 5 || 5)));
    const pad = (n) => String(n).padStart(2, '0');
    const local = `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
    input.value = local;
  }

  // ---------------------------
  // Init
  // ---------------------------
  async function init() {
    bindEvents();
    syncOptionRemoveButtons();
    setDefaultDeadline();

    state.service = getService();
    if (!state.service) {
      console.error('FedchBucketService not found. Load mockService.js or web3Service.js before ui.js');
      showToast({
        type: 'error',
        title: 'Сервис не подключён',
        message: 'Не найден window.FedchBucketService. Подключите mockService.js или web3Service.js перед ui.js.',
        duration: 0,
      });
      setText('founders-meta', 'ошибка');
      setText('proposals-meta', 'ошибка');
      setText('transfers-meta', 'ошибка');
      renderHeader();
      renderFormNotes();
      setHtml('founders-tbody', `
        <tr class="empty-row"><td colspan="5">
          <div class="empty-state"><span class="empty-icon" aria-hidden="true">!</span><span>Сервис не загружен.</span></div>
        </td></tr>`);
      setHtml('proposals-list', `<div class="empty-state empty-state-block"><span class="empty-icon" aria-hidden="true">!</span><span>Сервис не загружен.</span></div>`);
      setHtml('transfers-list', `<div class="empty-state empty-state-block"><span class="empty-icon" aria-hidden="true">!</span><span>Сервис не загружен.</span></div>`);
      return;
    }

    // Initial render
    renderHeader();
    renderFormNotes();

    // Subscribe to service events (mock/real)
    subscribeToServiceEvents();

    // Try to restore connection silently (if service supports it)
    try {
      if (typeof state.service.isWalletConnected === 'function' && state.service.isWalletConnected()) {
        if (typeof state.service.getUserState === 'function') {
          const user = await state.service.getUserState();
          if (user && user.isConnected) {
            state.user = { ...state.user, ...user };
          }
        }
      }
    } catch (e) {
      // ignore restore errors
      console.warn('restore connection failed:', e);
    }

    // Load data
    await loadAll({ silent: false });

    startClock();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();
