const $ = (sel) => document.querySelector(sel);

let editorOpen = false;

function b64encode(str) {
  return btoa(unescape(encodeURIComponent(str)));
}

function b64decode(str) {
  return decodeURIComponent(escape(atob(str)));
}

function encodeState(obj) {
  return b64encode(JSON.stringify(obj));
}

function decodeState(b64) {
  try {
    return JSON.parse(b64decode(b64));
  } catch {
    return null;
  }
}

function randomId(bytes = 6) {
  const buf = crypto.getRandomValues(new Uint8Array(bytes));
  return Array.from(buf, b => b.toString(16).padStart(2, '0')).join('');
}

function copyText(text) {
  navigator.clipboard.writeText(text).then(
    () => toast('Скопировано'),
    () => toast('Не удалось скопировать')
  );
}

function toast(msg) {
  const el = document.createElement('div');
  el.className = 'toast';
  el.textContent = msg;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 1800);
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, c => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  }[c]));
}

async function deriveKey(name, code) {
  const enc = new TextEncoder();
  const km = await crypto.subtle.importKey(
    'raw',
    enc.encode(`${name.toLowerCase().trim()}:${code.toUpperCase().trim()}`),
    'PBKDF2',
    false,
    ['deriveKey']
  );
  return crypto.subtle.deriveKey(
    { name: 'PBKDF2', salt: enc.encode('santa-v2-salt'), iterations: 120000, hash: 'SHA-256' },
    km,
    { name: 'AES-GCM', length: 256 },
    false,
    ['encrypt', 'decrypt']
  );
}

async function encryptForPerson(data, name, code) {
  const key = await deriveKey(name, code);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ct = await crypto.subtle.encrypt(
    { name: 'AES-GCM', iv },
    key,
    new TextEncoder().encode(JSON.stringify(data))
  );
  const buf = new Uint8Array(iv.length + ct.byteLength);
  buf.set(iv, 0);
  buf.set(new Uint8Array(ct), iv.length);
  return btoa(String.fromCharCode(...buf));
}

async function decryptForPerson(b64, name, code) {
  const raw = Uint8Array.from(atob(b64), c => c.charCodeAt(0));
  const iv = raw.slice(0, 12);
  const ct = raw.slice(12);
  const key = await deriveKey(name, code);
  const pt = await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ct);
  return JSON.parse(new TextDecoder().decode(pt));
}

function generateCode() {
  const buf = crypto.getRandomValues(new Uint8Array(4));
  return Array.from(buf, b => b.toString(16).padStart(2, '0')).join('').toUpperCase();
}

function shuffle(arr) {
  const a = [...arr];
  for (let i = a.length - 1; i > 0; i--) {
    const buf = new Uint32Array(1);
    crypto.getRandomValues(buf);
    const j = Math.floor((buf[0] / 0xFFFFFFFF) * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}

function findPairing(participants, exclusionsByGiver) {
  const lowerToName = new Map(participants.map(p => [p.name.toLowerCase(), p.name]));
  const receiversLower = new Set(lowerToName.keys());
  const matchReceiver = new Map();

  function tryAssign(giverLower, visited) {
    for (const r of receiversLower) {
      if (r === giverLower) continue;
      if (exclusionsByGiver.get(giverLower)?.has(r)) continue;
      if (visited.has(r)) continue;
      visited.add(r);
      const cur = matchReceiver.get(r);
      if (cur === undefined || tryAssign(cur, visited)) {
        matchReceiver.set(r, giverLower);
        return true;
      }
    }
    return false;
  }

  for (const giver of shuffle([...receiversLower])) {
    if (!tryAssign(giver, new Set())) {
      throw new Error(
        'Невозможно провести жеребьёвку с текущими исключениями — уменьшите число отмеченных ограничений.'
      );
    }
  }

  return [...matchReceiver.entries()].map(([rLower, gLower]) => ({
    giver: lowerToName.get(gLower),
    receiver: lowerToName.get(rLower)
  }));
}

function saveAdminState(roomId, state) {
  localStorage.setItem('santa_room_' + roomId, JSON.stringify(state));
}

function loadAdminState(roomId) {
  try {
    const raw = localStorage.getItem('santa_room_' + roomId);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null;
  }
}

function autoParseExclusions(text, participants) {
  const lowerToName = new Map(participants.map(p => [p.name.toLowerCase(), p.name]));
  const result = new Set();
  (text || '')
    .split(/[,;\n]+/)
    .map(s => s.trim().toLowerCase())
    .filter(Boolean)
    .forEach(t => {
      const name = lowerToName.get(t);
      if (name) result.add(name);
    });
  return [...result];
}

function renderExclusionEditor(state) {
  return state.participants.map(giver => {
    const excluded = new Set(giver.manualExclusions || []);
    const others = state.participants.filter(p => p.name !== giver.name);
    const checks = others.length
      ? others.map(r => `
          <label class="check">
            <input type="checkbox"
              data-exclude-giver="${escapeHtml(giver.name)}"
              data-exclude-receiver="${escapeHtml(r.name)}"
              ${excluded.has(r.name) ? 'checked' : ''}>
            <span>${escapeHtml(r.name)}</span>
          </label>
        `).join('')
      : '<span class="hint">Нет других участников</span>';
    return `
      <div class="exclusion-block">
        <div class="exclusion-head">
          <b>${escapeHtml(giver.name)}</b>
          ${giver.exclusions ? `<span class="declared">Заявлено: «${escapeHtml(giver.exclusions)}»</span>` : ''}
        </div>
        <div class="exclusion-checks">${checks}</div>
      </div>
    `;
  }).join('');
}

async function route() {
  const p = new URLSearchParams(location.search);
  if (p.has('admin')) return renderAdmin(p.get('admin'));
  if (p.has('room')) return renderRoom(p.get('room'));
  if (p.has('reveal')) return renderReveal(p.get('reveal'));
  return renderHome();
}

function renderHome() {
  $('#app').innerHTML = `
    <h1>Тайный Дед Мороз</h1>
    <p class="subtitle">Распределение подарков для вашей компании</p>
    <section>
      <h2>Создать комнату</h2>
      <input id="title" placeholder="Название комнаты" maxlength="60">
      <button id="create">Создать</button>
    </section>
    <section class="hint-block">
      <h3>Как это работает</h3>
      <ol>
        <li><b>Создатель</b> создаёт комнату и получает панель управления и ссылку для участников.</li>
        <li><b>Участники</b> открывают ссылку, регистрируются и получают свою ссылку — её нужно переслать создателю.</li>
        <li><b>Создатель</b> вставляет эти ссылки в панель, видит всех и запускает жеребьёвку.</li>
        <li>Перед жеребьёвкой создатель проверяет и при необходимости корректирует вручную, кому кто не дарит.</li>
        <li>Для каждого участника генерируется личная ссылка и код — создатель отправляет их приватно.</li>
        <li>Участник открывает ссылку, вводит имя и код и видит, кому дарит.</li>
      </ol>
      <p class="hint">Данные комнаты хранятся в браузере создателя. Не очищайте данные этого сайта.</p>
    </section>
  `;
  $('#create').onclick = () => {
    const title = $('#title').value.trim();
    if (!title) return toast('Введите название');
    const roomId = randomId();
    const state = { title, participants: [], isClosed: false, drawn: false, assignments: null, secrets: null };
    saveAdminState(roomId, state);
    location.href = `?admin=${roomId}`;
  };
}

async function renderAdmin(roomId) {
  const state = loadAdminState(roomId);
  if (!state) {
    $('#app').innerHTML = `
      <h1>Комната не найдена</h1>
      <p>Данные комнаты хранятся только в браузере, где она создавалась. Откройте ссылку в том же браузере.</p>
      <p><a href="${location.pathname}">На главную</a></p>
    `;
    return;
  }

  const publicState = {
    title: state.title,
    participants: state.participants,
    isClosed: state.isClosed
  };
  const shareUrl = `${location.origin}${location.pathname}?room=${encodeURIComponent(encodeState(publicState))}`;

  let html = `
    <h1>${escapeHtml(state.title)}</h1>
    <p class="hint">Панель создателя. Не передавайте эту ссылку никому.</p>

    <section>
      <h3>Ссылка для участников</h3>
      <p class="hint">Отправьте её всем. После регистрации каждый пришлёт вам свою ссылку — вставьте её ниже.</p>
      <div class="row">
        <input readonly id="share-url" value="${escapeHtml(shareUrl)}">
        <button id="copy-share">Копировать</button>
      </div>
    </section>
  `;

  if (!state.drawn) {
    if (editorOpen) {
      html += `
        <section>
          <h3>Проверка исключений</h3>
          <p class="hint">
            Отметьте галочками тех, кому каждый участник не должен дарить.
            Предзаполнено тем, что написали сами участники — поправьте вручную,
            если имя в заявке не совпало с именем в списке.
          </p>
          ${renderExclusionEditor(state)}
          <div class="row">
            <button id="draw-confirm">Провести жеребьёвку</button>
            <button id="draw-cancel" class="danger">Назад</button>
          </div>
          <p id="draw-error" class="error"></p>
        </section>
      `;
    } else {
      html += `
        <section>
          <h3>Добавить участника</h3>
          ${state.isClosed ? '<p class="error">Регистрация закрыта.</p>' : `
            <p class="hint">Вставьте ссылку, которую прислал участник:</p>
            <textarea id="paste-url" placeholder="https://...?room=..."></textarea>
            <button id="add-url">Добавить по ссылке</button>
            <hr>
            <p class="hint">Или вручную:</p>
            <input id="manual-name" placeholder="Имя">
            <input id="manual-excl" placeholder="Кому не дарить (через запятую)">
            <button id="add-manual">Добавить</button>
            <p id="add-error" class="error"></p>
          `}
        </section>
        <section>
          <h3>Участники (${state.participants.length})</h3>
          <ul>
            ${state.participants.length
              ? state.participants.map((p, i) => `
                  <li>
                    <span>
                      <b>${escapeHtml(p.name)}</b>
                      ${p.exclusions ? `<small> — не дарит: ${escapeHtml(p.exclusions)}</small>` : ''}
                    </span>
                    ${!state.isClosed ? `<button class="tiny danger" data-remove="${i}">Удалить</button>` : ''}
                  </li>`).join('')
              : '<li class="hint">Пока никого</li>'}
          </ul>
          <div class="row">
            <button id="draw" ${state.participants.length < 2 ? 'disabled' : ''}>Провести жеребьёвку</button>
            ${!state.isClosed ? '<button id="close">Закрыть регистрацию</button>' : ''}
          </div>
          <p class="hint">
            После нажатия откроется экран проверки исключений — там можно
            вручную скорректировать, кому кто не дарит.
          </p>
        </section>
      `;
    }
  } else {
    const giverToReceiver = new Map(state.assignments.map(a => [a.giver, a.receiver]));
    const links = {};
    const codes = {};
    for (const p of state.participants) {
      const receiver = giverToReceiver.get(p.name);
      const secret = state.secrets[p.name];
      const blob = await encryptForPerson({ receiver }, p.name, secret);
      links[p.name] = `${location.origin}${location.pathname}?reveal=${encodeURIComponent(blob)}`;
      codes[p.name] = secret;
    }
    html += `
      <section>
        <h3>Жеребьёвка проведена</h3>
        <p class="hint">
          Отправьте каждому участнику ссылку и код приватно (лучше — разными сообщениями или через разные каналы). Без кода расшифровать назначение нельзя.
        </p>
        <table class="reveal-table">
          <tr><th>Участник</th><th>Ссылка</th><th>Код</th></tr>
          ${state.participants.map(p => `
            <tr>
              <td>${escapeHtml(p.name)}</td>
              <td><button class="tiny" data-copy-link="${escapeHtml(p.name)}">Скопировать</button></td>
              <td><code>${codes[p.name]}</code> <button class="tiny" data-copy-code="${escapeHtml(p.name)}">Скопировать</button></td>
            </tr>`).join('')}
        </table>
      </section>
      <section>
        <h3>Экспорт и управление</h3>
        <div class="row">
          <button id="export">Скачать Excel</button>
          <button id="reset-draw" class="danger">Пережеребьевать</button>
        </div>
        <p class="hint">При пережеребьёвке прежние ссылки перестанут работать — сгенерируйте новые.</p>
      </section>
    `;

    setTimeout(() => {
      document.querySelectorAll('[data-copy-link]').forEach(btn => {
        btn.onclick = () => copyText(links[btn.dataset.copyLink]);
      });
      document.querySelectorAll('[data-copy-code]').forEach(btn => {
        btn.onclick = () => copyText(codes[btn.dataset.copyCode]);
      });
    }, 0);
  }

  $('#app').innerHTML = html;

  $('#copy-share')?.addEventListener('click', () => copyText($('#share-url').value));

  if (!state.drawn && editorOpen) {
    document.querySelectorAll('input[data-exclude-giver]').forEach(cb => {
      cb.addEventListener('change', () => {
        const giverName = cb.dataset.excludeGiver;
        const receiverName = cb.dataset.excludeReceiver;
        const p = state.participants.find(x => x.name === giverName);
        if (!p) return;
        const current = new Set(p.manualExclusions || []);
        if (cb.checked) current.add(receiverName);
        else current.delete(receiverName);
        p.manualExclusions = [...current];
        saveAdminState(roomId, state);
      });
    });

    $('#draw-confirm')?.addEventListener('click', () => {
      const errEl = $('#draw-error');
      errEl.textContent = '';
      try {
        const excl = new Map();
        for (const p of state.participants) {
          const set = new Set((p.manualExclusions || []).map(n => n.toLowerCase()));
          if (set.size) excl.set(p.name.toLowerCase(), set);
        }
        const pairs = findPairing(state.participants, excl);
        const secrets = {};
        for (const p of state.participants) secrets[p.name] = generateCode();
        state.assignments = pairs;
        state.secrets = secrets;
        state.drawn = true;
        editorOpen = false;
        saveAdminState(roomId, state);
        renderAdmin(roomId);
      } catch (e) {
        errEl.textContent = e.message;
      }
    });

    $('#draw-cancel')?.addEventListener('click', () => {
      editorOpen = false;
      renderAdmin(roomId);
    });
  } else if (!state.drawn) {
    document.querySelectorAll('[data-remove]').forEach(btn => {
      btn.onclick = () => {
        state.participants.splice(+btn.dataset.remove, 1);
        saveAdminState(roomId, state);
        renderAdmin(roomId);
      };
    });

    $('#add-url')?.addEventListener('click', () => {
      const errEl = $('#add-error');
      errEl.textContent = '';
      try {
        const url = $('#paste-url').value.trim();
        const u = new URL(url);
        const b64 = u.searchParams.get('room');
        if (!b64) throw new Error('Это не ссылка регистрации');
        const s = decodeState(b64);
        if (!s) throw new Error('Не удалось прочитать ссылку');
        const existing = new Set(state.participants.map(p => p.name.toLowerCase()));
        const fresh = s.participants.filter(p => !existing.has(p.name.toLowerCase()));
        if (fresh.length === 0) throw new Error('Новых участников не найдено');
        state.participants.push(...fresh);
        saveAdminState(roomId, state);
        renderAdmin(roomId);
      } catch (e) {
        errEl.textContent = e.message;
      }
    });

    $('#add-manual')?.addEventListener('click', () => {
      const errEl = $('#add-error');
      errEl.textContent = '';
      const name = $('#manual-name').value.trim();
      const excl = $('#manual-excl').value.trim();
      if (!name) {
        errEl.textContent = 'Введите имя';
        return;
      }
      if (state.participants.some(p => p.name.toLowerCase() === name.toLowerCase())) {
        errEl.textContent = 'Участник с таким именем уже есть';
        return;
      }
      state.participants.push({ name, exclusions: excl });
      saveAdminState(roomId, state);
      renderAdmin(roomId);
    });

    $('#draw')?.addEventListener('click', () => {
      for (const p of state.participants) {
        if (!p.manualExclusions) {
          p.manualExclusions = autoParseExclusions(p.exclusions, state.participants);
        }
      }
      editorOpen = true;
      saveAdminState(roomId, state);
      renderAdmin(roomId);
    });

    $('#close')?.addEventListener('click', () => {
      state.isClosed = true;
      saveAdminState(roomId, state);
      renderAdmin(roomId);
    });
  } else {
    $('#export')?.addEventListener('click', () => {
      const wb = XLSX.utils.book_new();

      const aoa = [['Даритель', 'Получатель']];
      for (const a of state.assignments) aoa.push([a.giver, a.receiver]);
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(aoa), 'Назначения');

      const info = [['Имя', 'Исключения']];
      for (const p of state.participants) {
        const manual = (p.manualExclusions || []).join(', ');
        info.push([p.name, manual || p.exclusions || '']);
      }
      XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet(info), 'Участники');

      XLSX.writeFile(wb, `santa-${roomId}.xlsx`);
    });

    $('#reset-draw')?.addEventListener('click', () => {
      if (!confirm('Сбросить результаты жеребьёвки и вернуться к регистрации?')) return;
      state.drawn = false;
      state.assignments = null;
      state.secrets = null;
      editorOpen = false;
      saveAdminState(roomId, state);
      renderAdmin(roomId);
    });
  }
}

function renderRoom(b64) {
  const state = decodeState(b64);
  if (!state) {
    $('#app').innerHTML = '<h1>Неверная ссылка</h1>';
    return;
  }
  const names = state.participants.map(p => p.name);

  $('#app').innerHTML = `
    <h1>${escapeHtml(state.title)}</h1>
    <section>
      <p>Участников: <b>${names.length}</b></p>
      <p>${names.length ? names.map(escapeHtml).join(', ') : 'Пока никого'}</p>
      ${state.isClosed ? '<p class="error">Регистрация закрыта</p>' : ''}
    </section>

    ${!state.isClosed ? `
      <section id="form-section">
        <h3>Регистрация</h3>
        <input id="j-name" placeholder="Ваше имя">
        <input id="j-excl" placeholder="Кому не дарить (имена через запятую, необязательно)">
        <button id="j-go">Зарегистрироваться</button>
        <p id="j-err" class="error"></p>
      </section>
      <section id="result-section" style="display:none">
        <h3>Готово</h3>
        <p>Скопируйте эту ссылку и отправьте её создателю комнаты:</p>
        <div class="row">
          <input readonly id="result-url">
          <button id="copy-result">Копировать</button>
        </div>
        <p class="hint">Создатель вставит вашу ссылку в панель — после этого вы появитесь в списке.</p>
      </section>
    ` : ''}
  `;

  $('#j-go')?.addEventListener('click', () => {
    const errEl = $('#j-err');
    errEl.textContent = '';
    const name = $('#j-name').value.trim();
    const excl = $('#j-excl').value.trim();
    if (!name) {
      errEl.textContent = 'Введите имя';
      return;
    }
    if (names.some(n => n.toLowerCase() === name.toLowerCase())) {
      errEl.textContent = 'Такое имя уже занято';
      return;
    }
    const newState = {
      title: state.title,
      participants: [...state.participants, { name, exclusions: excl }],
      isClosed: state.isClosed
    };
    const url = `${location.origin}${location.pathname}?room=${encodeURIComponent(encodeState(newState))}`;
    $('#result-url').value = url;
    $('#result-section').style.display = 'block';
    $('#form-section').style.display = 'none';
    $('#copy-result').onclick = () => copyText(url);
    window.scrollTo({ top: document.body.scrollHeight, behavior: 'smooth' });
  });
}

function renderReveal(b64) {
  $('#app').innerHTML = `
    <h1>Ваша пара</h1>
    <section>
      <p>Введите имя и код, которые прислал создатель:</p>
      <input id="r-name" placeholder="Ваше имя">
      <input id="r-code" placeholder="Код (например, A3F9C12B)" maxlength="16">
      <button id="r-go">Показать</button>
      <p id="r-err" class="error"></p>
      <div id="r-result"></div>
    </section>
  `;

  $('#r-go').addEventListener('click', async () => {
    const errEl = $('#r-err');
    const resEl = $('#r-result');
    errEl.textContent = '';
    resEl.innerHTML = '';
    const name = $('#r-name').value.trim();
    const code = $('#r-code').value.trim();
    if (!name || !code) {
      errEl.textContent = 'Введите имя и код';
      return;
    }
    try {
      const data = await decryptForPerson(b64, name, code);
      resEl.innerHTML = `
        <h3>Вы дарите подарок:</h3>
        <p class="highlight">${escapeHtml(data.receiver)}</p>
      `;
    } catch {
      errEl.textContent = 'Не удалось расшифровать. Проверьте имя и код.';
    }
  });
}

route();