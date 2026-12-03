const csrfToken = () => $('meta[name="csrf-token"]').attr('content');

// id просматриваемого турнира (атрибут data-tournament на body);
// пусто на страницах без турнира (например, 404) — параметр не добавляется
const tournamentId = () => document.body.dataset.tournament || '';

// статус турнира (атрибут data-tournament-status на body) или undefined,
// если страницы без турнира
const tournamentStatus = () => {
  const s = document.body.dataset.tournamentStatus;
  return s === undefined || s === '' ? undefined : Number(s);
};

// добавляет ?tournament=<id> к URL, если турнир задан.
// Для write-запросов параметр добавляет глобальный ajaxPrefilter ниже
const withTournament = (url) => {
  const id = tournamentId();
  return id ? `${url}${url.includes('?') ? '&' : '?'}tournament=${id}` : url;
};

// ко всем запросам (чтение и мутация) со страницы турнира добавляем
// ?tournament=<id>: расчёты и изменения идут по турниру, открытому в
// браузере, а не по глобальному current. URL, уже содержащие tournament=,
// и абсолютные адреса не трогаем
$.ajaxPrefilter((options) => {
  const id = tournamentId();
  const url = options.url || '';
  if (!id || /^https?:\/\//i.test(url) || url.includes('tournament=')) return;
  options.url = `${url}${url.includes('?') ? '&' : '?'}tournament=${id}`;
});


$.ajaxSetup({
  beforeSend: (xhr) => xhr.setRequestHeader('CSRF-Token', csrfToken())
});

const scrollToId = (id) => {
  $('html,body').animate({scrollTop: $("#" + id).offset().top}, 'slow');
}

const age = (date) => {
  const MS_PER_YEAR = 1000 * 60 * 60 * 24 * 365.2425;
  const [day, month, year] = date.split('.');
  return Math.floor((new Date().getTime() - new Date(+year, +month - 1, +day).getTime()) / MS_PER_YEAR);
}

const isPhone = () => {
  return !isNotPhone();
}

const isNotPhone = () => {
  let details = new UserAgent().parse(navigator.userAgent);
  return details.isDesktop || details.isTablet || details.isSmartTV;
}

const playerSexStyle = (sex) => {
  return sex ?
      {css: {"white-space": "nowrap", "background-color": "rgba(100,149,237,0.13)"}} :
      {css: {"background-color": "rgba(250,218,221,0.33)"}};
}

/** Узкие плитки «Выигрывает»/«Проигрывает» и «Шанс …» карточки игрока: если
 *  полное имя соигрока не влезло в строку, укорачиваем его до «Фамилия И.»;
 *  уже краткое или влезшее не трогаем. Вызывается после вставки карточки и
 *  через ResizeObserver при любой смене раскладки. */
const fitCoPlayerNames = (root) => {
  if (!root) return;
  const rows = [...root.querySelectorAll('td.co-player, div.pw-chance-row.co-player')];
  rows.forEach((row) => {
    if (row.scrollWidth <= row.clientWidth) return;
    const span = row.querySelector('span.text-nowrap');
    if (!span || !span.lastChild) return;
    const parts = span.textContent.trim().split(/\s/);
    if (parts.length < 2 || parts[1].endsWith('.')) return;
    span.lastChild.textContent = '\u00A0' + `${parts[0]} ${parts[1].charAt(0)}.`;
  });
};

if (document.fonts) {
  document.fonts.ready.then(() => fitCoPlayerNames(document.getElementById('player-window')));
}

/** Следит за размером плиток соигроков текущей карточки: ResizeObserver
 *  срабатывает и при первом показе, и при любой последующей смене
 *  раскладки — подгонка имён не зависит от момента вызова. */
let coFitObserver = null;
const watchCoPlayerNames = (root) => {
  coFitObserver?.disconnect();
  coFitObserver = null;
  if (!root) return;
  coFitObserver = new ResizeObserver(() => fitCoPlayerNames(root));
  root.querySelectorAll('.pw-tile-win, .pw-tile-lose, .pw-tile-chance').forEach((tile) => coFitObserver.observe(tile));
};

/** Открывает модальное окно игрока: загружает карточку /web/players/<id>
 *  (с ?tournament=<id> — матчи карточки по открытому турниру)
 *  в #player-window и рисует график рейтинга из /api/ratings/<id>.
 *  Адрес синхронизируется: в URL добавляется ?player=<id>, чтобы ссылкой
 *  можно было поделиться. */
const openPlayerWindow = (id) => {
  // привязка модалки к адресу (кнопки назад/вперёд тоже работают)
  const url = new URL(location.href);
  if (url.searchParams.get('player') !== String(id)) {
    url.searchParams.set('player', id);
    history.pushState({}, '', url);
  }

  // ?tab=<имя> и ?all=1 — вкладка карточки и раскрытие «За всё время»,
  // синхронизированные с адресом; прокидываются в запрос, чтобы карточка
  // открылась в том же виде, каким делится ссылка
  let cardUrl = withTournament(`/web/players/${id}`);
  const params = new URLSearchParams(location.search);
  if (params.get('tab')) {
    cardUrl += `${cardUrl.includes('?') ? '&' : '?'}tab=${encodeURIComponent(params.get('tab'))}`;
  }
  if (params.get('all') === '1') {
    cardUrl += `${cardUrl.includes('?') ? '&' : '?'}all=1`;
  }

  $.ajax({
        url: cardUrl,
        type: 'GET',
        cache: false,
        success: html => {
          $("#player-window").html(html);
          // getOrCreateInstance, а не new: при переходах игрок→соигрок модалка
          // уже показана, но у нового экземпляра свой _isShown=false и свой
          // backdrop — при закрытии крестиком удалялся только последний,
          // остальные .modal-backdrop оставались серым экраном
          bootstrap.Modal.getOrCreateInstance('#player-window').show();
          // тултипы карточки (знак зодиака и др.): контент перерисовывается
          // ajax'ом — после каждой вставки инициализируем заново
          $('#player-window [data-bs-toggle="tooltip"]').each(function () {
            bootstrap.Tooltip.getOrCreateInstance(this);
          });
          // узкие плитки «Выигрывает»/«Проигрывает»: полное имя могло не
          // влезть в строку — укорачиваем до «Фамилия И.» (как в плитках
          // «Шанс …»); раскладка меняется и после показа (график, скроллбар
          // модалки) — следим за размером плиток, а не ловим момент
          watchCoPlayerNames(document.getElementById('player-window'));
          // график стартует после вставки карточки: при параллельном запросе
          // рейтингов canvas ещё не существовал и new Chart терялся навсегда
          drawPlayerRatingChart(id);
        },
      }
  );
}

const drawPlayerRatingChart = (id) => {
  $.ajax({
    type: 'GET',
    url: `/api/ratings/${id}`,
    async: true,
    success: data => {
      const canvas = document.getElementById('player-window-rating');
      // графика нет: у нового игрока пустая история рейтинга
      if (!canvas || !data.length) {
        canvas?.classList.add('d-none');
        return;
      }
      new Chart(canvas.getContext('2d'), {
        type: 'scatter',
        data: {
          datasets: [{
            label: 'Рейтинг',
            data: data,
            showLine: true,
            lineTension: 0.3,
            borderColor: 'rgb(13, 110, 253)'
          }],
        },
        options: {
          scales: {
            x: {
              type: 'time',
              time: {
                unit: 'month',
                displayFormats: {
                  month: 'MMM yyyy'
                }
              }
            },
            y: {}
          },
          // легенда «Рейтинг» дублирует очевидное — не показываем
          plugins: {
            legend: { display: false }
          }
        }
      });
    },
  });
}

const playerRatingGroupsFormatter = (rating, B_max, C_max, D_max, E_max, F_max, G_max, H_max) => {
  let group;
  let rate;
  if (rating <= H_max) {
    group = 'H';
    rate = 0 + ' - ' + H_max;
  } else if (rating <= G_max) {
    group = 'G';
    rate = (H_max + 1) + ' - ' + G_max;
  } else if (rating <= F_max) {
    group = 'F';
    rate = (G_max + 1) + ' - ' + F_max;
  } else if (rating <= E_max) {
    group = 'E';
    rate = (F_max + 1) + ' - ' + E_max;
  } else if (rating <= D_max) {
    group = 'D';
    rate = (E_max + 1) + ' - ' + D_max;
  } else if (rating <= C_max) {
    group = 'C';
    rate = (D_max + 1) + ' - ' + C_max;
  } else if (rating <= B_max) {
    group = 'B';
    rate = (C_max + 1) + ' - ' + B_max;
  } else {
    group = 'A';
    rate = (B_max + 1) + '++';
  }

  return isPhone() ? (rating || `<math><mo>&minus;</mo></math>`) : '<div title="' + group + ': ' + rate
      + '" class="group-letter"><div class="group-letter-bg secondary-info">'
      + group + '</div>' + (rating || '<math><mo>&minus;</mo></math>') + '</div>';
};

const playerRatingGroupsStyle = (rating, B_max, C_max, D_max, E_max, F_max, G_max, H_max) => {
  if (rating <= H_max) { // сделать запрос в базу с tournament_settings.H_max
    return {css: {"background-color": "rgba(255,255,255,0.33)"}};
  } else if (rating <= G_max) {
    return {css: {"background-color": "rgba(238,130,238,0.33)"}};
  } else if (rating <= F_max) {
    return {css: {"background-color": "rgba(75,0,130,0.33)"}};
  } else if (rating <= E_max) {
    return {css: {"background-color": "rgba(0,0,255,0.33)"}};
  } else if (rating <= D_max) {
    return {css: {"background-color": "rgba(0,128,0,0.33)"}};
  } else if (rating <= C_max) {
    return {css: {"background-color": "rgba(255,255,0,0.33)"}};
  } else if (rating <= B_max) {
    return {css: {"background-color": "rgba(255,165,0,0.33)"}};
  } else {
    return {css: {"background-color": "rgba(255,0,0,0.33)"}};
  }
}

const date2DatabaseFormat = (date = new Date()) => date.toISOString().replace('T', ' ').substring(0, 19);

// ===== живое табло 110: чётность кортов и подача =====

// разметка маркеров — как на табло Новой лиги (game.js): палочки корта
// у пар (две — чётный/правый корт, одна — нечётный/левый), воланчик
// у подающего. В одиночных разрядах (МО/ЖО) палочек нет — корт один
const PARITY_EVEN_SVG_110 = '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="2.2" y="1" width="2.6" height="10" rx="1.3" fill="currentColor"/><rect x="7.2" y="1" width="2.6" height="10" rx="1.3" fill="currentColor"/></svg>';
const PARITY_ODD_SVG_110 = '<svg viewBox="0 0 12 12" aria-hidden="true"><rect x="4.7" y="1" width="2.6" height="10" rx="1.3" fill="currentColor"/></svg>';

// состояние табло на пару команд (modalId = tournament-groups-board-<t1>-<t2>):
// even1/even2 — чётные игроки команд, serve — подающий, party1/party2 —
// очки текущей партии (гейт свапа чётности «только до первого очка»).
// Обновляется ответами increase/decrease/serve/swap/type-pos и restoreBoardScores
const board110State = new Map();

// сохранение Board110State из ответа роутов и перерисовка маркеров
const updateBoard110State = (modal, state) => {
  if (!state) return;
  board110State.set(modal.id, {
    even1: state.even_1_user_id,
    even2: state.even_2_user_id,
    serve: state.serve_user_id,
    // старые ответы роутов (кэш SW) без колонок — партия считается начатой
    party1: state.party_score_1 ?? 1,
    party2: state.party_score_2 ?? 1,
  });
  renderBoardMarkers(modal);
};

// игроки видимой группы разряда колонки табло: [{id, avatar}] в порядке DOM
const board110ColumnPlayers = (modal, scoreEl) => {
  const type = modal.querySelector('.board-game-type-current')?.textContent.trim();
  const column = scoreEl.closest('.col');
  const cell = type && column.querySelector(`[data-type="${type}"]`);
  return cell ? Array.from(cell.querySelectorAll('.board-player'), (p) => ({
    id: Number(p.getAttribute('data-user-id')),
    avatar: p.querySelector('.board-player-avatar'),
    player: p,
  })) : [];
};

// маркеры чётности/подачи на табло 110: палочки — только в парных
// разрядах (МП/ЖП/СП) и только если чётный из состояния в ростере группы;
// чётный игрок переставляется первым. Воланчик — у подающего игрока
// своей колонки (в любом разряде). Колонка ↔ команда — по data-team-number
// счёта колонки (меняется при смене сторон)
const renderBoardMarkers = (modal) => {
  const state = board110State.get(modal.id);
  if (!state) return;
  for (const scoreId of ['board-score-l', 'board-score-r']) {
    const scoreEl = modal.querySelector(`#${scoreId}`);
    const team = Number(scoreEl.getAttribute('data-team-number'));
    const players = board110ColumnPlayers(modal, scoreEl);
    const even = team === 1 ? state.even1 : state.even2;
    // парный разряд: у обоих игроков по палочкам; база (чётный неизвестен
    // или вне ростера группы) — без палочек
    const paired = players.length === 2 && players.some(p => p.id === even);
    players.forEach((p, i) => {
      p.avatar.querySelector('.board-parity')?.remove();
      p.avatar.querySelector('.board-serve')?.remove();
      if (paired) {
        p.avatar.insertAdjacentHTML('beforeend', `<i class="board-parity ${p.id === even ? 'board-parity-even' : 'board-parity-odd'}" title="${p.id === even ? 'Чётный корт' : 'Нечётный корт'}" aria-hidden="true">${p.id === even ? PARITY_EVEN_SVG_110 : PARITY_ODD_SVG_110}</i>`);
      }
      if (state.serve !== null && p.id === state.serve) {
        p.avatar.insertAdjacentHTML('beforeend', '<i class="board-serve" title="Подаёт" aria-hidden="true"></i>');
      }
      // чётный — первым в ячейке группы
      if (paired && p.id === even && i === 1) {
        p.player.parentElement.prepend(p.player);
      }
    });
  }
};

const increaseBoardScore = (el, team_1_id, team_2_id, team_number) => {
  // матч до 110 очков: дальше счёт не увеличивается
  if (parseInt(el.textContent) >= 110) return;
  const modal = el.closest('.modal');
  // разряд без выставленных игроков не начинается: бип и плашка с
  // причиной, запрос не отправляется (сервер гейтит то же условие)
  const type = modal.querySelector('.board-game-type-current')?.textContent.trim();
  const emptyCol = [...modal.querySelectorAll('.board-avatars [data-type]')]
      .find((c) => c.getAttribute('data-type') === type && c.querySelectorAll('.board-player').length === 0);
  if (emptyCol) {
    const teamName = emptyCol.closest('.col')?.querySelector('.board-team-name span')?.textContent.trim() ?? '';
    showBoardRefusePlate(modal, `В команде «${teamName}» не выставлены игроки в разряде ${type}`);
    return;
  }
  let increasedValue = parseInt(el.textContent) + 1;
  el.textContent = increasedValue;
  // стык партий (type-pos) отправляется из колбэка ответа increase —
  // порядок запросов гарантирован; при реверсе сервер увидел бы счёт
  // до границы, отказал бы — game_type_pos остался бы старым
  let afterIncrease = null;
  $.post(`/api/games/current110/increase?team_1_id=${team_1_id}&team_2_id=${team_2_id}&team_number=${team_number}`,
      {}, (state) => {
        if (!state) {
          // отказ сервера (нет матча/пары или пустой ростер на старте
          // партии — прямой запрос мимо пре-чека): счёт откатываем
          el.textContent = String(increasedValue - 1);
          boardBeep(220, 0.1, 0.2);
          return;
        }
        updateBoard110State(modal, state);
        if (afterIncrease) afterIncrease();
      });
  // тактильный и звуковой отклик на каждое очко; на границе партии
  // свой отдельный сигнал (flashPartyWin) — короткий не дублируем.
  // navigator.vibrate нет на iOS Safari — там остаётся только бип
  navigator.vibrate?.(30);
  if (increasedValue % 11 !== 0) boardBeep();
  // кнопка смены сторон видна только при 0:0
  const swap = modal.querySelector('.board-swap');
  if (swap) swap.hidden = true;
  // очко набрано лидером матча (у кого строго больше очков) — от этого
  // зависят автосмена сторон и завершение партии на кратном 11 счёте
  const opponent = modal.querySelector(el.id === 'board-score-l' ? '#board-score-r' : '#board-score-l');
  const opponentScore = parseInt(opponent.textContent);
  const scoredByLeader = increasedValue > opponentScore;
  // автоматическая смена сторон: порог 6, 17, 28 … 105 (6 + 11k), набранный
  // лидером; при равном счёте и при доборе догоняющей смены нет. Каждый
  // порог лидер проходит один раз → до 10 смен за матч
  if (scoredByLeader && increasedValue % 11 === 6 && increasedValue < 110) {
    swapBoardSidesEl(modal);
    showBoardSwapPlate(modal);
  }
  if (increasedValue % 11 === 0) {
    // партия заканчивается, только когда кратный 11 счёт достигает лидер:
    // вспышка-анимация и сдвиг типа игры — только у него; догоняющая
    // команда, добравшаяся до того же кратного 11 счёта, партию не
    // закрывает (без анимации, автозачёта и сдвига типа игры); на 110
    // матч окончен — победитель всегда
    if (scoredByLeader || increasedValue === 110) flashPartyWin(el);
    // 110-е очко выигрывает матч: салют, корона над счётом, последняя
    // партия в списке — серым; без автозачёта и сдвига типа игры
    if (increasedValue === 110) {
      boardSalute(el);
      el.classList.add('winner');
      grayBoardLastType(el);
      return;
    }
    if (scoredByLeader) {
      // автозачёт: проигравший партию получает минимум 5 очков за неё
      // (добор до 5×номер партии, как на сервере)
      opponent.textContent = Math.max(opponentScore, 5 * increasedValue / 11);
      // пауза между партиями: обратный отсчёт, прерывается кнопкой.
      // Плашка до advanceBoardGameType: она показывает состав следующей
      // игры, вычисленный от текущего типа
      showBoardBreakPlate(modal, Number(modal.getAttribute('data-game-break')) || 0);
      advanceBoardGameType(el);
      // стык партий на сервере: новый разряд строки, наследование половин
      // и подача победителя. Индекс — среди строк без разделителя «•»
      // (0..9, два круга по пять разрядов); сам POST — из колбэка
      // ответа increase (afterIncrease, порядок гарантирован)
      const rows = Array.from(modal.querySelectorAll('.board-game-types .board-game-type'))
          .filter((r) => r.textContent.trim() !== '•');
      const current = modal.querySelector('.board-game-type-current');
      afterIncrease = () => {
        const typePos = rows.indexOf(current);
        if (typePos !== -1) {
          $.post(`/api/games/current110/type-pos?team_1_id=${team_1_id}&team_2_id=${team_2_id}&type_pos=${typePos}`,
              {}, (state) => updateBoard110State(modal, state));
        }
      };
      // перевернуть табло
      // создать новую игру
      // убрать статус текущей у предыдущей
    }
  }
};

// пауза между партиями (настройка game_break): после счёта, кратного 11,
// закрывает табло обратным отсчётом; кнопка «Продолжить» прерывает до
// истечения, по нулю секунд плашка закрывается сама. 0 — пауза выключена
let boardBreakInterval = null;
// игроки с ФИ и аватаркой на плашках: показываем состав СЛЕДУЮЩЕЙ игры —
// тип берём из списка разрядов (строка после текущей, через разделитель
// «•»), игроков клонируем из соответствующей группы колонок табло.
// Подзаголовок — «ПРИГОТОВИТЬСЯ [тип]:». Следующего типа нет (последняя
// партия) — показываем видимых игроков без типа в подзаголовке
const cloneBoardPlayers = (modal, overlay, left, right) => {
  const current = modal.querySelector('.board-game-type-current');
  let next = current && current.nextElementSibling;
  while (next && !next.classList.contains('board-game-type')) next = next.nextElementSibling;
  if (next && next.textContent.trim() === '•') next = next.nextElementSibling;
  const type = next ? next.textContent.trim() : null;
  // круг игры: блоки разрядов до и после разделителя «•» — первый и второй
  // круг; номер = сколько разделителей выше строки следующей игры + 1
  let circle = 1;
  if (next) {
    const rows = Array.from(modal.querySelectorAll('.board-game-types .board-game-type'));
    circle = rows.slice(0, rows.indexOf(next)).filter((r) => r.textContent.trim() === '•').length + 1;
  }
  // «ПРИГОТОВИТЬСЯ» — только на плашке смены сторон; на плашке таймаута
  // (новая игра) — только тип с кругом
  overlay.querySelector('.board-swap-plate-subtitle').innerHTML = overlay.classList.contains('board-break-overlay')
      ? (type ? `${type} · ${circle}` : '')
      : (type ? `ПРИГОТОВИТЬСЯ: ${type} · ${circle}` : '');
  modal.querySelectorAll('.modal-body .board-avatars').forEach((column, i) => {
    const group = type && column.querySelector(`[data-type="${type}"]`);
    const players = group
        ? group.querySelectorAll('.board-player')
        : column.querySelectorAll('[data-type]:not([hidden]) .board-player');
    const side = modal.querySelector(i === 0 ? left : right);
    // маркеры чётности/подачи в клонах не нужны: группа следующего разряда
    // могла получить их в прошлый раз, когда этот разряд был текущим
    // (повторное закрытие партии после decrease→increase) — на плашке
    // подача новой партии ещё не назначена
    side.replaceChildren(...Array.from(players, (p) => {
      const clone = p.cloneNode(true);
      clone.querySelectorAll('.board-parity, .board-serve').forEach((m) => m.remove());
      return clone;
    }));
  });
};

const showBoardBreakPlate = (modal, seconds) => {
  const overlay = modal.querySelector('.board-break-overlay');
  if (!overlay || seconds <= 0) return;
  const counter = overlay.querySelector('.board-break-seconds');
  let left = seconds;
  counter.textContent = left;
  cloneBoardPlayers(modal, overlay, '.board-break-players-left', '.board-break-players-right');
  overlay.hidden = false;
  clearInterval(boardBreakInterval);
  boardBreakInterval = setInterval(() => {
    left -= 1;
    if (left <= 0) return hideBoardBreakPlate(overlay);
    counter.textContent = left;
  }, 1000);
};

// «Продолжить» на плашке паузы: прерываем отсчёт и возвращаем табло в игру
const hideBoardBreakPlate = (btn) => {
  clearInterval(boardBreakInterval);
  btn.closest('.board-break-overlay').hidden = true;
};

// подбор размера названий команд на табло: уменьшаем шрифт так, чтобы
// каждое название умещалось в одну строку своей колонки; размер общий —
// по самому длинному названию, чтобы оба выглядели одинаково
const fitBoardTeamNames = (modal) => {
  const names = modal.querySelectorAll('.board-team-name');
  if (names.length !== 2) return;
  names.forEach((n) => { n.style.fontSize = ''; });
  // доступная ширина: колонка минус боковые паддинги самой строки названия
  const avail = (n) => {
    const cs = getComputedStyle(n);
    return n.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
  };
  // скрытая модалка меряется нулями: деление дало бы NaN/Infinity и
  // «подгон» молча не применился — ждём реальной отрисовки; span мог быть
  // утрачен (старая сессия после свапа сторон) — не подгоняем, не падая
  if (Array.from(names).some((n) => avail(n) <= 0 || (n.querySelector('span')?.offsetWidth ?? 0) <= 0)) return;
  // итеративно: ширина текста не строго линейна кеглю (веб-шрифт Raleway,
  // пробелы), поэтому после каждой смены кегля перемеряем и уточняем,
  // пока оба названия не умещаются в свою колонку
  for (let i = 0; i < 6; i++) {
    const scale = Math.min(...Array.from(names, (n) => Math.min(1, avail(n) * 0.98 / (n.querySelector('span')?.offsetWidth || Infinity))));
    if (scale >= 1) break;
    names.forEach((n) => { n.style.fontSize = `${parseFloat(getComputedStyle(n).fontSize) * scale}px`; });
  }
  // iOS: WebKit text autosizing надувает отрисовку текста в повёрнутом
  // transform-поддереве (modal-content повёрнут на 90°, CSS-ширина 844px
  // при viewport 390px — движок считает, что контент «не влезает»).
  // Ни text-size-adjust на любом уровне, ни contain, ни will-change,
  // ни компенсация кеглем (деление на измеренный буст) не работают:
  // реальный буст на устройстве не равен эмулированному. Поэтому название
  // рисуется в canvas — растр автосайзинг не масштабирует, кегль на экране
  // совпадает с расчётным. Сам span остаётся в потоке скрытым: по нему
  // мерится ширина текста, в нём живёт текст при смене сторон.
  // Кегль ограничен высотой полосы названия. Только iOS
  // (в Android Chrome поворот нативный, без transform — надувания нет)
  if (document.body.classList.contains('phone') && /iP(hone|ad|od)/.test(navigator.userAgent)) {
    drawBoardTeamNames(modal);
  }
};

// отрисовка названий команд табло в canvas (iOS-телефон, см. fitBoardTeamNames):
// кегль — уже подогнанный (span остаётся скрытым в потоке, замер по нему);
// перерисовка идемпотентна — вызывается и из подгона, и после смены сторон
const drawBoardTeamNames = (modal) => {
  modal.querySelectorAll('.board-team-name').forEach((n) => {
    const span = n.querySelector('span');
    if (!span) return;
    span.style.visibility = 'hidden';
    let canvas = n.querySelector('canvas.board-name-canvas');
    if (!canvas) {
      canvas = document.createElement('canvas');
      canvas.className = 'board-name-canvas';
      n.appendChild(canvas);
    }
    const w = n.clientWidth;
    const h = n.clientHeight;
    if (w <= 0 || h <= 0) return;
    const dpr = window.devicePixelRatio || 1;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    canvas.style.width = `${w}px`;
    canvas.style.height = `${h}px`;
    const cs = getComputedStyle(span);
    const ctx = canvas.getContext('2d');
    ctx.scale(dpr, dpr);
    // кегль ограничен высотой полосы названия (на телефоне 6vw): ширину
    // даёт подгон по span, выше полосы рисовать нельзя — обрежется
    const fs = Math.min(parseFloat(n.style.fontSize || cs.fontSize), h * 0.95);
    ctx.font = `${cs.fontStyle} ${cs.fontWeight} ${fs}px ${cs.fontFamily}`;
    ctx.fillStyle = cs.color;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(span.textContent, w / 2, h / 2 + 1);
  });
};

// минус очко (корректировка судьёй): DOM сразу, БД — синхронно с сервером;
// низкий бип фэйла — откат очка, а не очко в игре
const decreaseBoardScore = (el, team_1_id, team_2_id, team_number) => {
  // счёт 0 — ниже не убавляем
  if (parseInt(el.textContent) <= 0) return;
  const before = parseInt(el.textContent);
  el.textContent = before - 1;
  boardBeep(220, 0.1, 0.2);
  // возврат на 0:0 — кнопка смены сторон возвращается (прячется на первом очке)
  const modal = el.closest('.modal');
  const left = modal.querySelector('#board-score-l');
  const right = modal.querySelector('#board-score-r');
  if (parseInt(left.textContent) === 0 && parseInt(right.textContent) === 0) {
    const swap = modal.querySelector('.board-swap');
    if (swap) swap.hidden = false;
  }
  // убавляемое очко закрывало партию (кратный 11 счёт лидера): сервер
  // откатывает разряд строки — синхронно откатываем строку типа и составы
  const opponent = modal.querySelector(el.id === 'board-score-l' ? '#board-score-r' : '#board-score-l');
  if (before % 11 === 0 && before > parseInt(opponent.textContent)) revertBoardGameType(modal);
  $.post(`/api/games/current110/decrease?team_1_id=${team_1_id}&team_2_id=${team_2_id}&team_number=${team_number}`,
      {}, (state) => updateBoard110State(modal, state));
};

// салют при выигранном матче: лёгкие искры вокруг счёта, каждая
// разлетается по своему направлению и исчезает; на вёрстку не влияет
// (position: absolute, pointer-events: none)
const boardSalute = (el) => {
  const colors = ['#ffd700', '#ff4d4d', '#4da6ff', '#7dff7d', '#ff9de2'];
  for (let i = 0; i < 14; i++) {
    const spark = document.createElement('span');
    spark.className = 'board-spark';
    spark.style.background = colors[i % colors.length];
    const angle = Math.PI * 2 * i / 14 + Math.random() / 4;
    const distance = 9 + Math.random() * 9; // vh
    spark.style.setProperty('--dx', `${Math.cos(angle) * distance}vh`);
    spark.style.setProperty('--dy', `${Math.sin(angle) * distance}vh`);
    el.appendChild(spark);
    setTimeout(() => spark.remove(), 1300);
  }
};

// матч окончен на 110: текущая (последняя) партия списка — тоже
// сыгранная, серым; счёт текущим в списке больше не помечается
const grayBoardLastType = (el) => {
  const modal = el.closest('.modal');
  modal.querySelectorAll('.board-game-type-current').forEach(row => {
    row.classList.remove('board-game-type-current');
    row.classList.add('secondary-info');
  });
};

// смена сторон на табло: меняются местами имена, аватары, счёт (счёт
// команды продолжает идти за ней) и onclick счётов — целиком, потому
// что в нём зашит номер команды (team_number)
const swapBoardSidesEl = (modal) => {
  const left = modal.querySelector('#board-score-l');
  const right = modal.querySelector('#board-score-r');
  // текст — внутри span: запись textContent в сам .board-team-name
  // уничтожила бы span, подгон названий (fitBoardTeamNames) остался бы
  // без измеряемого узла и отвалился до переоткрытия модалки
  const nameSpans = modal.querySelectorAll('.board-team-name span');
  [nameSpans[0].textContent, nameSpans[1].textContent] = [nameSpans[1].textContent, nameSpans[0].textContent];
  // полоски цветов команд по торцам переезжают вместе со сторонами:
  // левый торец всегда цвета команды, играющей слева
  const strips = modal.querySelectorAll('.board-team-strip');
  if (strips.length === 2) {
    const leftColor = strips[0].style.backgroundColor;
    strips[0].style.setProperty('background-color', strips[1].style.backgroundColor, 'important');
    strips[1].style.setProperty('background-color', leftColor, 'important');
  }
  // названия в canvas (iOS-телефон) живут поверх скрытых спанов — после
  // обмена текстами перерисовываем; на остальных устройствах canvas нет
  if (modal.querySelector('.board-name-canvas')) fitBoardTeamNames(modal);
  [left.textContent, right.textContent] = [right.textContent, left.textContent];
  const avatars = modal.querySelectorAll('.board-avatars');
  [avatars[0].innerHTML, avatars[1].innerHTML] = [avatars[1].innerHTML, avatars[0].innerHTML];
  const leftClick = left.getAttribute('onclick');
  left.setAttribute('onclick', right.getAttribute('onclick'));
  right.setAttribute('onclick', leftClick);
  // номер команды для жестов (свайп вверх/вниз) переезжает вместе со счётом
  const leftNumber = left.getAttribute('data-team-number');
  left.setAttribute('data-team-number', right.getAttribute('data-team-number'));
  right.setAttribute('data-team-number', leftNumber);
};

// ручная смена сторон (кнопка между названиями): доступна только при 0:0,
// кнопка прячется на первом очке. Повторные нажатия меняют стороны обратно.
// Без плашки — при 0:0 играть ещё не начали, счёт недоступен только
// визуально; плашка осталась для автосмены сторон на границах партий
const swapBoardSides = (btn) => {
  const modal = btn.closest('.modal');
  const left = modal.querySelector('#board-score-l');
  const right = modal.querySelector('#board-score-r');
  if (parseInt(left.textContent) !== 0 || parseInt(right.textContent) !== 0) return;
  swapBoardSidesEl(modal);
};

// плашка смены сторон: закрывает табло целиком (счёт и типы игр не видны),
// игру продолжает кнопка «Продолжить» — до неё счёт не изменить
const showBoardSwapPlate = (modal) => {
  // игроки с ФИ и аватаркой — как на табло: клонируем видимых игроков
  // текущего разряда из обеих колонок табло; слева — будущая левая
  // сторона (на обоих местах вызова swapBoardSidesEl уже отработал)
  cloneBoardPlayers(modal, modal.querySelector('.board-swap-overlay'), '.board-swap-players-left', '.board-swap-players-right');
  modal.querySelector('.board-swap-overlay').hidden = false;
};

// плашка отказа (разряд без выставленных игроков — гейт старта партии):
// компактная поверх табло с причиной, гаснет по клику (onclick в EJS)
const showBoardRefusePlate = (modal, text) => {
  modal.querySelector('.board-refuse-overlay .board-swap-plate-title').textContent = text;
  modal.querySelector('.board-refuse-overlay').hidden = false;
  boardBeep(220, 0.1, 0.2);
  navigator.vibrate?.(30);
};

const hideBoardRefusePlate = (el) => {
  el.hidden = true;
};


// «Продолжить» на плашке смены сторон: стороны уже поменяны, просто
// возвращаем табло в игру
const hideBoardSwapPlate = (btn) => {
  btn.closest('.board-swap-overlay').hidden = true;
};

// конец партии (счёт одной из сторон достиг 11/22/…/99): сдвигаем выбор
// типа игры на строку вниз по списку, разделитель «•» текущим не делаем.
// По новому типу переставляются аватары игроков (updateBoardAvatars из
// group.js — на момент события оба скрипта уже загружены).
const advanceBoardGameType = (el) => {  const modal = el.closest('.modal');
  const current = modal && modal.querySelector('.board-game-type-current');
  if (!current) return;
  let next = current.nextElementSibling;
  while (next && !next.classList.contains('board-game-type')) next = next.nextElementSibling;
  if (next && next.textContent.trim() === '•') next = next.nextElementSibling;
  if (!next) return;
  current.classList.remove('board-game-type-current');
  next.classList.add('board-game-type-current');
  markBoardPlayedTypes(modal);
  if (typeof updateBoardAvatars === 'function') updateBoardAvatars(modal);
  // маркеры прошлого разряда у новых игроков не значат ничего: прячем —
  // состояние обновит ответ type-pos (отправляет increaseBoardScore)
  renderBoardMarkers(modal);
};

// уже сыгранные игры табло (строки выше текущей, без разделителя «•»)
// выделяем серым (secondary-info), текущая и строки ниже — обычные
const markBoardPlayedTypes = (modal) => {
  const current = modal.querySelector('.board-game-type-current');
  if (!current) return;
  let row = current.previousElementSibling;
  while (row) {
    if (row.classList.contains('board-game-type') && row.textContent.trim() !== '•') {
      row.classList.add('secondary-info');
    }
    row = row.previousElementSibling;
  }
  // симметрично: после отката разряда строки ниже текущей перестают быть
  // «сыгранными» (деcrease за границу партии открывает партию обратно)
  row = current;
  while (row) {
    if (row.classList.contains('board-game-type')) row.classList.remove('secondary-info');
    row = row.nextElementSibling;
  }
};

// откат разряда (decrease убавил очко, закрывавшее партию) — обратный
// advanceBoardGameType: строка типа возвращается на предыдущую, составы
// колонок переставляются по предыдущему разряду; маркеры обновит ответ
// decrease (updateBoard110State)
const revertBoardGameType = (modal) => {
  const current = modal.querySelector('.board-game-type-current');
  if (!current) return;
  let prev = current.previousElementSibling;
  while (prev && (!prev.classList.contains('board-game-type') || prev.textContent.trim() === '•')) {
    prev = prev.previousElementSibling;
  }
  if (!prev) return; // первая партия — разряд не менялся
  current.classList.remove('board-game-type-current');
  prev.classList.add('board-game-type-current');
  markBoardPlayedTypes(modal);
  if (typeof updateBoardAvatars === 'function') updateBoardAvatars(modal);
  renderBoardMarkers(modal);
};

// короткий ненавязчивый бип: отклик на очко (880 Гц) и окончание партии
// (660 Гц). Контекст создаётся один раз и переиспользуется — на каждый
// клик новый AudioContext не выделяем; без поддержки AudioContext тихо
let _audioContext = null;
const boardBeep = (frequency = 880, gainValue = 0.05, seconds = 0.12) => {
  try {
    _audioContext ??= new (window.AudioContext || window.webkitAudioContext)();
    const context = _audioContext;
    // Chrome создаёт контекст suspended, пока не было жеста пользователя —
    // бипы как раз идут из кликов/тачей, возобновляем
    if (context.state === 'suspended') context.resume();
    const oscillator = context.createOscillator();
    const gain = context.createGain();
    oscillator.type = 'sine';
    oscillator.frequency.value = frequency;
    gain.gain.setValueAtTime(gainValue, context.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, context.currentTime + seconds);
    oscillator.connect(gain).connect(context.destination);
    oscillator.start();
    oscillator.stop(context.currentTime + seconds);
  } catch {
    // звук не критичен
  }
};

// окончание партии на табло: вспышка счёта + сигнал
// (alert() требовал подтверждения и останавливал взаимодействие)
const flashPartyWin = (el) => {
  $(el).addClass('party-win');
  setTimeout(() => $(el).removeClass('party-win'), 1500);
  boardBeep(660, 0.15, 0.5);
};

// свайп вверх по полю счёта табло — +1 очко, свайп вниз — минус очко
// (клик обрабатывает onclick в board.ejs). Делегирование на document: модалок табло несколько (по
// одной на пару команд), getElementById нашёл бы только первую. Порог
// 30px отсекает тап — его обрабатывает click. preventDefault гасит
// синтетический click после свайпа, иначе очко задвоится

// время последнего обработанного тач-жеста табло 110. iOS после
// preventDefault в touchend может всё же доставить синтетический click —
// на реальном iPhone тап по игроку на 0:0 давал и подачу, и очко:
// клик попадал в соседнюю зону счёта. Захват click на document гасит
// любые клики в модалке 110 в коротком окне после обработанного жеста
let board110TouchHandledAt = 0;
document.addEventListener('click', (e) => {
  if (board110TouchHandledAt
      && Date.now() - board110TouchHandledAt < 400
      && e.target.closest?.('[id^="tournament-groups-board-"]')) {
    e.stopPropagation();
    e.preventDefault();
  }
}, true);

const addScoreBoardHandlers = () => {
  let scoreEl = null;
  let start = null;
  document.addEventListener('touchstart', (e) => {
    scoreEl = e.target.closest?.('.board-score') ?? null;
    // табло Новой лиги (game.js) тоже имеет .board-score, но живёт
    // на своих эндпоинтах и без data-team-1-id — его пропускаем
    if (scoreEl && !scoreEl.hasAttribute('data-team-1-id')) scoreEl = null;
    if (scoreEl) {
      const t = e.changedTouches[0];
      start = {x: t.clientX, y: t.clientY};
    }
  }, {passive: true});
  // скролл подменяет touchend на touchcancel — свайп теряется; жёстко
  // гасим перемещение для жестов, начавшихся на счёте (touch-action: none
  // в CSS внутри повёрнутого контейнера iOS надёжно не работает)
  document.addEventListener('touchmove', (e) => {
    if (e.target.closest?.('.board-score')?.hasAttribute('data-team-1-id')) e.preventDefault();
  }, {passive: false});
  document.addEventListener('touchcancel', () => {
    scoreEl = null;
    start = null;
  });
  document.addEventListener('touchend', (e) => {
    if (!scoreEl) return;
    const el = scoreEl;
    scoreEl = null;
    const dx = e.changedTouches[0].clientX - start.x;
    const dy = e.changedTouches[0].clientY - start.y;
    start = null;
    // на телефоне в портрете контент повёрнут CSS на 90°: свайп «вверх по
    // табло» — движение пальца вправо по экрану (контентный верх = экранный
    // право), поэтому ось и знак — по dx; в ландшафте поворота нет — dy
    const rotated = document.body.classList.contains('phone')
        && window.matchMedia('(orientation: portrait)').matches;
    const dist = rotated ? dx : dy;
    const across = rotated ? dy : dx;
    if (Math.abs(dist) < 30) {
      // жест поперёк рабочей оси — не свайп и не тап: гасим синтетический
      // click, чтобы случайное очко не добавилось
      if (Math.abs(across) >= 30) {
        e.preventDefault();
        board110TouchHandledAt = Date.now();
      }
      return; // короткое касание: тап обрабатывает click
    }
    e.preventDefault(); // гасим синтетический click, иначе очко задвоится
    board110TouchHandledAt = Date.now();
    // dataset здесь не годится: data-team-1-id из-за цифры даёт ключ
    // "team-1Id" — читаем атрибуты напрямую. data-team-number переезжает
    // вместе со стороной при смене сторон (swapBoardSidesEl)
    const args = [
      Number(el.getAttribute('data-team-1-id')),
      Number(el.getAttribute('data-team-2-id')),
      Number(el.getAttribute('data-team-number')),
    ];
    // вверх по табло (в портрете — вправо по экрану) — +1 очко, вниз — минус
    if (rotated ? dist < 0 : dist > 0) decreaseBoardScore(el, ...args);
    else increaseBoardScore(el, ...args);
  }, {passive: false});
  // десктоп: правый клик по счёту — минус очко (корректировка судьёй),
  // левый остаётся +1. Гейт hover: на тач-устройствах долгий тап тоже
  // стреляет contextmenu — там уменьшение уже есть свайпом
  document.addEventListener('contextmenu', (e) => {
    const el = e.target.closest?.('.board-score');
    if (!el || !el.hasAttribute('data-team-1-id') || !window.matchMedia('(hover: hover)').matches) return;
    e.preventDefault();
    // dataset здесь не годится: data-team-1-id из-за цифры даёт ключ "team-1Id"
    decreaseBoardScore(el,
        Number(el.getAttribute('data-team-1-id')),
        Number(el.getAttribute('data-team-2-id')),
        Number(el.getAttribute('data-team-number')));
  });
};

// ===== табло 110: жесты судьи по игрокам =====
// свайп к напарнику — ручной свап чётности кортов пары, тап по чётному
// на 0:0 — задать первого подающего. Только для модалок 110
// (tournament-groups-board-*): у НЛ (game-board-*) свои обработчики.
// Сервер повторно валидирует условия и на отказ возвращает пустой ответ

// id команд из id модалки (tournament-groups-board-<t1>-<t2>)
// id команд табло — из data-атрибутов модалки, не из id: id строится по
// game_id (у сетки матч может быть не создан), а парные конвенции <t1>-<t2>
// в разметке не существует
const board110TeamIds = (modal) => [
  Number(modal.getAttribute('data-team-1-id')),
  Number(modal.getAttribute('data-team-2-id')),
];

// тап/клик по игроку: на 0:0 чётному — подача, нечётному — свап чётности
// (судья сначала выставляет, кто чётный, затем тапом по нему — подачу);
// в игре — свап чётности (кто на каком корте; только до первого очка
// партии — гейт в swapPlayerParity110), сервер пересчитывает
// подачу по чётности счёта, так что инвариант подачи не ломается
const playerTap110 = (playerEl) => {
  const modal = playerEl.closest('.modal');
  const scores = [...modal.querySelectorAll('.board-score')].map((s) => Number(s.textContent));
  if (scores.some((s) => s !== 0)) return swapPlayerParity110(playerEl);
  const state = board110State.get(modal.id);
  if (!state) return;
  const userId = Number(playerEl.getAttribute('data-user-id'));
  // чётность пары: хранимая, а без неё (матч только начался, в БД NULL) —
  // база, первый игрок группы колонки; сервер резолвит NULL так же.
  // Одиночки: пары/чётности нет, подача — у единственного игрока
  const evenOf = (teamNumber) => {
    const stored = teamNumber === 1 ? state.even1 : state.even2;
    if (stored !== null && stored !== undefined) return stored;
    const scoreEl = modal.querySelector(teamNumber === 1 ? '#board-score-l' : '#board-score-r');
    return board110ColumnPlayers(modal, scoreEl)[0]?.id;
  };
  if (userId === evenOf(1) || userId === evenOf(2)) servePlayerTap110(playerEl);
  else swapPlayerParity110(playerEl);
};

// тап/двойной клик по чётному игроку на 0:0 — подача (условия уже
// проверены в playerTap110)
const servePlayerTap110 = (playerEl) => {
  const modal = playerEl.closest('.modal');
  const [team1, team2] = board110TeamIds(modal);
  $.post(`/api/games/current110/serve?team_1_id=${team1}&team_2_id=${team2}&user_id=${Number(playerEl.getAttribute('data-user-id'))}`,
      {}, (result) => updateBoard110State(modal, result));
};

// свайп к напарнику / клик по игроку — свап чётности кортов пары.
// Только в начале партии, до первого очка (партийные счёты из состояния,
// единственная точка входа — покрывает и тап, и свайп); после очка —
// низкий бип отказа. Сервер гейтит то же условием на party_score
const swapPlayerParity110 = (playerEl) => {
  const modal = playerEl.closest('.modal');
  const state = board110State.get(modal.id);
  if (state && (state.party1 !== 0 || state.party2 !== 0)) {
    boardBeep(220, 0.1, 0.2);
    return;
  }
  const team = playerEl.closest('.col')?.querySelector('.board-score')?.getAttribute('data-team-number');
  if (!team) return;
  const [team1, team2] = board110TeamIds(modal);
  $.post(`/api/games/current110/swap?team_1_id=${team1}&team_2_id=${team2}&team_number=${team}`,
      {}, (result) => {
        if (!result) return; // отказ движка (нет матча/пары) — без отклика
        updateBoard110State(modal, result);
        navigator.vibrate?.(30);
        boardBeep(440, 0.08, 0.15);
      });
};

// тач-жесты по игроку (мобайл). preventDefault гасит синтетические
// click/dblclick, чтобы тап не сработал как десктопный
let playerTouch110 = null;
document.addEventListener('touchstart', (e) => {
  const playerEl = e.target.closest?.('.board-player') ?? null;
  if (!playerEl || !playerEl.closest('[id^="tournament-groups-board-"]')) return;
  const t = e.changedTouches[0];
  playerTouch110 = {el: playerEl, x: t.clientX, y: t.clientY};
}, {passive: true});

document.addEventListener('touchmove', (e) => {
  // жёстко гасим скролл для жестов, начавшихся на игроках табло 110
  if (playerTouch110) e.preventDefault();
}, {passive: false});

document.addEventListener('touchcancel', () => {
  playerTouch110 = null;
});

document.addEventListener('touchend', (e) => {
  const playerEl = e.target.closest?.('.board-player') ?? null;
  if (!playerEl || !playerTouch110 || playerTouch110.el !== playerEl) return;
  const t = e.changedTouches[0];
  const dx = t.clientX - playerTouch110.x;
  const dy = t.clientY - playerTouch110.y;
  playerTouch110 = null;
  e.preventDefault();
  board110TouchHandledAt = Date.now();
  const state = board110State.get(playerEl.closest('.modal').id);
  if (!state) return;
  // ось жеста — ось «к напарнику», не ось счёта: пара внутри ячейки —
  // flex-ряд по контентному X, при CSS-повороте портрета он ложится на
  // экранную вертикаль (напарник сверху/снизу), в ландшафте — на
  // горизонталь (напарник слева/справа). Как в НЛ: там свайп по игроку
  // всегда по dy (контент НЛ в портрете повёрнут так же)
  const rotated = document.body.classList.contains('phone')
      && window.matchMedia('(orientation: portrait)').matches;
  const dist = rotated ? dy : dx;
  const across = rotated ? dx : dy;
  if (Math.abs(dist) < 30) {
    if (Math.abs(across) >= 30) return; // поперечный жест — не тап
    state._tapHandled = Date.now(); // страховка: если preventDefault не погасил click
    playerTap110(playerEl);
    return;
  }
  // направление «к напарнику»: первый в ячейке группы — контентно левее
  // (в портрете — экранный верх, в ландшафте — слева), второй — правее
  const cellPlayers = [...playerEl.closest('[data-type]').querySelectorAll('.board-player')];
  const towardPartner = cellPlayers.indexOf(playerEl) === 0 ? dist > 0 : dist < 0;
  if (!towardPartner) return;
  swapPlayerParity110(playerEl);
}, {passive: false});

// десктоп: клик по игроку — та же семантика, что тап на телефоне
// (0:0: чётный — подача, нечётный — свап чётности; в игре — свап)
$(document).on('click', '[id^="tournament-groups-board-"] .board-player', function () {
  const state = board110State.get(this.closest('.modal').id);
  if (!state) return;
  if (state._tapHandled && Date.now() - state._tapHandled < 500) return; // мобильный тап
  playerTap110(this);
});

const winValue = (lostValue) => {
  // очки победителя в гейме. game_point/max_point — настройки турнира
  // (data-атрибуты на body, проставляются в index.ejs); формула повторяет
  // matchHistoryWinPoints из index.js: до game_point, при равном счёте —
  // до разницы в 2, но не выше max_point. 21/31 — значения по умолчанию,
  // когда настройка не передана (страницы без турнира).
  // Баланса нет, когда game_point == max_point: гейм играется строго
  // до game_point, никакого «до разницы в 2» при равном счёте
  const gamePoint = Number(document.body.dataset.gamePoint) || 21;
  const maxPoint = Number(document.body.dataset.maxPoint) || gamePoint + 10;
  if (maxPoint <= gamePoint) return gamePoint;
  return lostValue < gamePoint - 1 ? gamePoint : (lostValue < maxPoint - 1 ? lostValue + 2 : maxPoint);
};

const refresh = {
  block: {
    by: {
      id: (id) => $(`#${id}`).load(location.href + ` #${id}>*`, ''),
    },
    player: () => refresh.block.by.id('player'),
    select: () => refresh.block.by.id('select-block'),
  },
  table: {
    player: () => $('#player-table').bootstrapTable('refresh', {silent: true}),
    archive: () => $('#player-archive-table').bootstrapTable('refresh', {silent: true}),
    court: () => $('#cort-table').bootstrapTable('refresh', {silent: true}),
    settings: () => $('#settings-table').bootstrapTable('refresh', {silent: true}),
  }
}

const hide = {
  register: {
    __base: $('#tournament-new-registration-hint'),
    __func: (name) => hide.register.__base.find(`[name=${name}]`).closest('div').addClass('d-none').find('input[type=text]').val('').trigger('input'),
    all: () => hide.register.__base.find('.row div').each((i, e) => $(e).addClass('d-none').find('input[type=text]').val('')).trigger('input'),
    search: () => $('.tournament-new-registration-input').val('').closest('div.row').addClass('d-none'),
    user: {
      existed: {
        section: () => hide.register.__base.find('#tournament-new-existed-user').addClass('d-none'),
      },
    },
    lastname: () => hide.register.__func('ln'),
    firstname: () => hide.register.__func('fn'),
    patronymic: () => hide.register.__func('pn'),
    account: () => hide.register.__func('account'),
    rate: () => hide.register.__func('rate'),
  },
  player: {
    column: {
      paid: () => $('#player-table').bootstrapTable('hideColumn', 'paid'),
    }
  }
}

const show = {
  register: {
    __base: $('#tournament-new-registration-hint'),
    __func: (name, value) =>
        show.register.__base
        .find(`[name=${name}]`)
        .prop('size', value ? value.toString().length : 15)
        .prop('value', value)
        .closest('div.d-none')
        .removeClass('d-none'),
    user: {
      existed: {
        section: () => show.register.__base.find('#tournament-new-existed-user').removeClass('d-none'),
        addButton: () => show.register.__base.find('#tournament-new-add-existed-user').removeClass('d-none'),
      },
      new: {
        all: () => {
          show.register.all();
          show.register.user.new.regRstButton();
          hide.register.user.existed.section();
        },
        regAddButton: () => $('#tournament-new-registration-hint-reg-btn').closest('div.d-none').removeClass('d-none'),
        regRstButton: () => $('#tournament-new-registration-hint-reset-btn').removeClass('d-none'),
        regButtons: () => {
          show.register.user.new.regAddButton();
          show.register.user.new.regRstButton();
        },
      }
    },
    search: () => $('.tournament-new-registration-input').closest('div.row').removeClass('d-none'),
    all: () => show.register.__base.find('.row div.d-none').each((i, e) => $(e).removeClass('d-none')),
    lastname: (value) => show.register.__func('ln', value),
    firstname: (value) => show.register.__func('fn', value),
    patronymic: (value) => show.register.__func('pn', value),
    account: (value) => show.register.__func('account', value),
    rate: (value) => show.register.__func('rate', value),
    sex: (lastname, firstname, patronymic) => _.times(2, () => // костыль - иначе не работает
        $('#tournament-new-registration-hint-sex')
        .closest('div.d-none')
        .removeClass('d-none')
        .find('input')
        .prop('checked', new SexByRussianName(lastname, firstname, patronymic || '').get_gender())
    ),
  },
  player: {
    column: {
      delta_today: () => $('#player-table').bootstrapTable('showColumn', 'delta_today'),
    }
  }
}

const toggler = {
  toggle: (el) => {
    const closable = $(el).closest('div').nextAll('div.closable').first();
    if (closable.hasClass('d-none')) {
      toggler.show(closable);
    } else {
      toggler.hide(closable);
    }
  },
  hide: (closable) => {
    closable.addClass('d-none');
    closable.prev('div.row').find('.toggler').removeClass('bi-chevron-down').addClass('bi-chevron-up').css({'color': 'blue', '-webkit-text-stroke': '1px'});
    closable.next('hr').show();
    $.cookie(closable.attr('id'), false);
  },
  show: (closable) => {
    closable.removeClass('d-none');
    closable.prev('div.row').find('.toggler').removeClass('bi-chevron-up').addClass('bi-chevron-down').css({'color': '', '-webkit-text-stroke': ''});
    closable.next('hr').hide();
    $.cookie(closable.attr('id'), true);
  },
};

const capitalizeFirstLetter = (string) => {
  if (!string) {
    return '';
  }
  return string.charAt(0).toUpperCase() + string.slice(1);
}

// [а-яёА-ЯЁ]: «ё» (U+0451) вне диапазона а-я — без него «Семён» режется до «Сем»
const parseName = (name) => name.match(/(?<lastname>[а-яёА-ЯЁ]+)?(\s+)?(?<firstname>[а-яёА-ЯЁ]+)?(\s+)?(?<patronymic>[а-яёА-ЯЁ]+)?/).groups;

/** Сброс query-параметров адреса без перезагрузки страницы
 *  (?player=<id>, ?tab=<имя>, ?all=1 после действий, их исчерпавших). */
const resetQuery = () => history.replaceState({}, '', location.pathname);

/** Показывает всплывающее уведомление (Bootstrap-тост) в правом нижнем углу.
 *  Используется глобальным обработчиком ajaxError для сообщений об ошибках. */
const showToast = (message, variant = 'danger') => {
  const toast = $(`
      <div class="toast align-items-center text-bg-${variant} border-0" role="alert" aria-live="assertive" aria-atomic="true">
        <div class="d-flex">
          <div class="toast-body">${$('<div>').text(message).html()}</div>
          <button type="button" class="btn-close btn-close-white me-2 m-auto" data-bs-dismiss="toast" aria-label="Закрыть"></button>
        </div>
      </div>`);

  $('#toast-container').append(toast);
  new bootstrap.Toast(toast, {delay: 6000}).show();
  toast.on('hidden.bs.toast', () => toast.remove());
};

/** Копирует текст в буфер обмена. navigator.clipboard доступен только в
 *  secure context, для остального — скрытая textarea с execCommand. */
const copyToClipboard = (text, onDone) => {
  const fallback = () => {
    const textarea = document.createElement('textarea');
    textarea.value = text;
    textarea.style.position = 'fixed';
    textarea.style.opacity = '0';
    document.body.appendChild(textarea);
    textarea.select();
    try {
      document.execCommand('copy');
      onDone();
    } finally {
      textarea.remove();
    }
  };

  if (navigator.clipboard && window.isSecureContext) {
    navigator.clipboard.writeText(text).then(onDone, fallback);
  } else {
    fallback();
  }
};

$(document).on('shown.bs.modal', (e) => {
  // названия команд на табло: общий подобранный размер после отрисовки.
  // iOS Safari: в момент shown замер может быть нулевым/устаревшим —
  // перемеряем несколько раз, пока модалка открыта
  if (!e.target.querySelector('.board-team-name')) return;
  fitBoardTeamNames(e.target);
  [150, 400, 1000].forEach((ms) => setTimeout(() => {
    if (e.target.classList.contains('show')) fitBoardTeamNames(e.target);
  }, ms));
});

// перемер названий открытого табло: веб-шрифт Raleway мог догрузиться
// после открытия (первое открытие на телефоне) — ширины текста меняются,
// и подобранный кегль перестаёт умещаться; ресайз — смена ориентации,
// у колонок другая ширина. Размер по-прежнему общий для обеих команд —
// по самому длинному названию
const refitOpenBoardNames = () => {
  const modal = [...document.querySelectorAll('.modal')]
      .find((m) => m.classList.contains('show') && m.querySelector('.board-team-name'));
  if (modal) fitBoardTeamNames(modal);
};
document.fonts?.ready.then(refitOpenBoardNames);
window.addEventListener('resize', refitOpenBoardNames);
// iOS Safari: fonts.ready может отработать раньше, чем веб-шрифт реально
// применится к узлам (и при первом открытии модалки resize не приходит) —
// следим за шириной самих названий: применение/подмена шрифта меняет
// ширину спана, наблюдатель перемеряет открытое табло. Подгон меняет
// кегль → ширина спана → снова событие: сходится, когда всё умещается
if (typeof ResizeObserver === 'function') {
  let boardNameRefitQueued = false;
  const boardNameRO = new ResizeObserver(() => {
    if (boardNameRefitQueued) return;
    boardNameRefitQueued = true;
    requestAnimationFrame(() => {
      boardNameRefitQueued = false;
      refitOpenBoardNames();
    });
  });
  document.querySelectorAll('.modal .board-team-name span').forEach((s) => boardNameRO.observe(s));
  // и за контейнером табло: его ширина = 100dvh, на iOS dvh живой — тулбар
  // Safari складывается/раскладывается, колонки сужаются/растут, а ширина
  // nowrap-спана при этом не меняется (overflow наружу) — без этого
  // наблюдателя перемер по сужению не приходит, названия уезжают
  document.querySelectorAll('[id^="tournament-groups-board-"] .modal-content').forEach((m) => boardNameRO.observe(m));
}

$(document).on('click', '.tournament-name-copy', function () {
  // текст шеры собран в data-share; {REG_LEFT} — скобка про регистрацию:
  // есть отсчёт (статус «Регистрация») → остаток в полных сутках или
  // «(сегодня)», если меньше суток; отсчёта нет → «(закончилась)»
  let text = String($(this).data('share'));
  const unitMillis = {d: 864e5, h: 36e5, m: 6e4, s: 1e3};
  const countdown = String($('#tournament-info time').not('.reg-end-since, .reg-end-since-badge').attr('datetime') || '');
  // datetime у отсчёта перезаписывается плагином countDown в ISO 8601
  // duration («P2DT23H25M8S»), пока не тикнуло — серверный формат
  // («2d 23h 25m 8s»); парсим оба, регистр не важен
  const units = countdown.match(/\d+[dhms]/gi) || [];
  const millis = units.reduce((acc, u) => acc + parseInt(u, 10) * unitMillis[u.slice(-1).toLowerCase()], 0);
  const days = Math.floor(millis / 864e5);
  const regLeft = countdown
      ? (days > 0 ? ` (осталось: ${days}д)` : ' (сегодня)')
      : ' (закончилась)';
  text = text.replace('{REG_LEFT}', regLeft);
  copyToClipboard(text, () => showToast('Информация о турнире скопирована', 'success'));
});

$(document).on('click', '.coords-copy', function () {
  copyToClipboard(String($(this).data('coords')), () => showToast('Координаты скопированы', 'success'));
});

// копирование достижения (кнопка в заголовке карточки достижений):
// смайлик, название, описание, значение и ФИ игроков
$(document).on('click', '.achievement-copy', function () {
  copyToClipboard(String($(this).data('copy')), () => showToast('Достижение скопировано', 'success'));
});

/** Скачивает .ics (RFC 5545) с событием турнира: клик по кнопке в шапке
 *  открывает/сохраняет файл, календарное приложение импортирует событие.
 *  Время события в данных считается UTC — DTSTART/DTEND помечаются
 *  суффиксом Z, тайзона турнира не участвует. */
const addEventToCalendar = (button) => {
  const $button = $(button);
  // '2026-01-01 21:00:00' → '20260101T210000'
  const icsDate = (value) => String(value).replace(' ', 'T').replaceAll(/[-:]/g, '');
  const escapeIcs = (text) => String(text).replaceAll(/([,;\\])/g, '\\$1').replaceAll('\n', '\\n');

  const start = $button.data('start');
  const lines = [
    'BEGIN:VCALENDAR',
    'VERSION:2.0',
    'PRODID:-//badmr//Tournament//RU',
    'BEGIN:VEVENT',
    `UID:${Date.now()}@badmr`,
    // '2026-10-21T12:15:30.123Z' → '20261021T121530Z'
    `DTSTAMP:${new Date().toISOString().replaceAll(/[-:]/g, '').slice(0, 15)}Z`,
    `DTSTART:${icsDate(start)}Z`
  ];
  const end = $button.data('end');
  if (end) {
    // у незавершённого турнира длительность не задана — DTEND опускается
    lines.push(`DTEND:${icsDate(end)}Z`);
  }
  lines.push(
      `SUMMARY:${escapeIcs($button.data('name'))}`,
      `LOCATION:${escapeIcs($button.data('location'))}`,
      'END:VEVENT',
      'END:VCALENDAR'
  );

  const blob = new Blob([lines.join('\r\n')], {type: 'text/calendar;charset=utf-8'});
  const link = document.createElement('a');
  link.href = URL.createObjectURL(blob);
  link.download = `${String($button.data('name')).replaceAll(/[/\\:*?"<>|]/g, '_')}.ics`;
  link.click();
  URL.revokeObjectURL(link.href);
};

$(document).on('click', '.tournament-calendar', function () {
  addEventToCalendar(this);
});

// одна точка обработки ошибок AJAX: сервер отдаёт тело вида {error: message}
// (promise-мидлвара), при статусе 0 соединения не было вовсе.
// textStatus приходит 4-м аргументом; 'abort' — это не потеря связи, а
// осознанный обрыв запроса (перезагрузка страницы, refresh bootstrap-table)
$(document).ajaxError((event, xhr, settings, errorThrown) => {
  if (xhr.status === 0 && errorThrown !== 'abort') {
    // в офлайн-режиме не-API запросы (карточка игрока /web/players и пр.)
    // закономерно падают со статусом 0: тост «нет связи» там ложный —
    // состояние уже показывает плашка офлайна
    if (!window.__badmrOffline) showToast('Нет связи с сервером');
    return;
  } else if (xhr.status === 0) {
    return;
  }
  let message;
  try {
    message = JSON.parse(xhr.responseText).error;
  } catch {
    // тело не JSON — покажем статус
  }
  showToast(message || `Ошибка ${xhr.status}`);
});

/** Диалог подтверждения вместо window.confirm: bootstrap-модалка
 *  создаётся динамически, onConfirm вызывается только после «Удалить». */
const confirmAction = (message, onConfirm) => {
  $('#confirm-action-modal').remove();
  $('body').append(`
      <div class="modal fade" id="confirm-action-modal" tabindex="-1" aria-hidden="true">
        <div class="modal-dialog modal-dialog-centered modal-sm">
          <div class="modal-content">
            <div class="modal-body">${$('<div>').text(message).html()}</div>
            <div class="modal-footer py-2">
              <button type="button" class="btn btn-secondary btn-sm" data-bs-dismiss="modal">Отмена</button>
              <button type="button" class="btn btn-danger btn-sm" id="confirm-action-ok">Удалить</button>
            </div>
          </div>
        </div>
      </div>`);

  const modal = new bootstrap.Modal('#confirm-action-modal');
  $('#confirm-action-ok').on('click', () => {
    modal.hide();
    onConfirm();
  });
  $('#confirm-action-modal').on('hidden.bs.modal', () => $('#confirm-action-modal').remove());
  modal.show();
};

/** «N г. N мес. N д. назад» для дат в прошлом — календарная разница дат
 *  без заимствования часов: другой день — уже «1 д. назад», даже если
 *  прошло меньше суток (окончание вчера в 17:00 сегодня утром — не
 *  «сегодня», а «1 д. назад»). */
const calendarPartsSince = (datetime) => {
  const end = new Date(datetime);
  if (isNaN(end.getTime())) {
    return [];
  }
  const now = new Date();

  let days = now.getDate() - end.getDate();
  let months = now.getMonth() - end.getMonth();
  let years = now.getFullYear() - end.getFullYear();
  if (days < 0) { months--; days += new Date(now.getFullYear(), now.getMonth(), 0).getDate(); }
  if (months < 0) { years--; months += 12; }

  const parts = [];
  if (years > 0) { parts.push(`${years} г.`); }
  if (months > 0) { parts.push(`${months} мес.`); }
  if (days > 0) { parts.push(`${days} д.`); }
  return parts;
};

/** Компактное «1сек»/«1мин»/«5ч»/«3д»/«4мес»/«3г» для красного бейджа
 *  телефона — только старшая единица. Дни — календарная разница дат,
 *  как в calendarPartsSince (без заимствования часов); в пределах одного
 *  календарного дня часы/минуты/секунды. */
const sinceCompact = (datetime) => {
  const end = new Date(datetime);
  if (isNaN(end.getTime())) {
    return '';
  }
  const now = new Date();

  let days = now.getDate() - end.getDate();
  let months = now.getMonth() - end.getMonth();
  let years = now.getFullYear() - end.getFullYear();
  if (days < 0) { months--; days += new Date(now.getFullYear(), now.getMonth(), 0).getDate(); }
  if (months < 0) { years--; months += 12; }

  if (years > 0) { return `${years}г`; }
  if (months > 0) { return `${months}мес`; }
  if (days > 0) { return `${days}д`; }

  // тот же календарный день — часы/минуты/секунды неотрицательны
  let secs = now.getSeconds() - end.getSeconds();
  let mins = now.getMinutes() - end.getMinutes();
  let hours = now.getHours() - end.getHours();
  if (secs < 0) { mins--; secs += 60; }
  if (mins < 0) { hours--; mins += 60; }
  if (hours > 0) { return `${hours}ч`; }
  if (mins > 0) { return `${mins}мин`; }
  return `${secs}сек`;
};
