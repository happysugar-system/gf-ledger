import { createAccidentAPI } from './accident-api.js';

export function mountAccidentPanel(root, gfClient) {
  const api = createAccidentAPI(gfClient);

  const stages = [
    '事故受付',
    '保険報告',
    '損害確認',
    '修理対応',
    '精算・完了'
  ];

  let data = null;
  let busy = false;
  let view = 0;
  let disposed = false;

  root.innerHTML = `
    <div style="padding:16px;max-width:1000px;margin:auto">
      <h2>事故対応管理</h2>
      <p>検証専用｜GOLD FIRST ONE</p>

      <button data-reload>最新情報を取得</button>
      <p data-message role="status"></p>

      <section data-detail hidden>
        <h3 data-title></h3>
        <p data-stage></p>
        <strong data-progress></strong>

        <div style="background:#eee;height:12px;
                    border-radius:8px;overflow:hidden">
          <div data-bar style="background:#ad8545;
                              height:100%"></div>
        </div>

        <div data-stages style="display:flex;
             flex-wrap:wrap;gap:8px;margin:16px 0">
        </div>

        <h3 data-task-title></h3>
        <div data-tasks></div>

        <h3>対応履歴</h3>
        <div data-history></div>
      </section>
    </div>
  `;

  const $ = name =>
    root.querySelector('[data-' + name + ']');

  function message(text) {
    $('message').textContent = text;
  }

  function node(tag, text) {
    const el = document.createElement(tag);
    if (text !== undefined) {
      el.textContent = text;
    }
    return el;
  }

  function formatDate(value) {
    if (!value) return '';
    return new Date(value).toLocaleString(
      'ja-JP',
      { timeZone: 'Asia/Tokyo' }
    );
  }

  function render() {
    if (disposed || !data) return;

    $('detail').hidden = false;

    const c = data.case;
    const tasks = data.tasks;
    const done = tasks.filter(t => t.done).length;
    const percent = Math.round(
      done / tasks.length * 100
    );

    $('title').textContent =
      '事故案件：' + c.receipt_id;

    $('stage').textContent =
      '現在の工程：' +
      (stages[c.stage] || '全工程完了');

    $('progress').textContent =
      done + '/' + tasks.length +
      ' 完了（' + percent + '%）';

    $('bar').style.width = percent + '%';

    $('reload').disabled = busy;
    $('stages').replaceChildren();

    stages.forEach((name, index) => {
      const button = node('button', name);

      button.style.cssText =
        'padding:10px;border:1px solid #ccc;' +
        'border-radius:8px;cursor:pointer;';

      if (index === view) {
        button.style.background = '#8b6529';
        button.style.color = '#fff';
      }

      button.disabled = busy;

      button.onclick = () => {
        view = index;
        render();
      };

      $('stages').append(button);
    });

    $('task-title').textContent =
      stages[view] + ' チェックリスト';

    $('tasks').replaceChildren();

    tasks
      .filter(t => t.stage === view)
      .forEach(task => {
        const row = node('div');

        row.style.cssText =
          'padding:16px 0;border-bottom:1px solid #ddd';

        const label = node('label');
        const check = node('input');

        check.type = 'checkbox';
        check.checked = task.done;

        check.style.cssText =
          'width:23px;height:23px;' +
          'vertical-align:middle;margin-right:10px;' +
          'accent-color:#997038';

        check.disabled =
          busy ||
          task.organization !== 'GF' ||
          task.stage > c.stage;

        check.onchange = () =>
          saveTask(task.task_id, check.checked);

        label.append(
          check,
          node('strong', task.label)
        );

        row.append(label);

        const owner = node(
          'p',
          '担当：' + (task.owner || '未設定')
        );

        row.append(owner);

        if (task.done) {
          row.append(node(
            'small',
            '完了：' +
            (task.completed_by || '') +
            ' ／ ' +
            formatDate(task.completed_at)
          ));
        } else {
          row.append(node('small', '未対応'));
        }

        $('tasks').append(row);
      });

    $('history').replaceChildren();

    if (!data.history.length) {
      $('history').append(
        node('p', 'まだ対応履歴はありません。')
      );
    }

    data.history.forEach(h => {
      $('history').append(node(
        'p',
        formatDate(h.created_at) +
        ' ｜ ' + h.actor +
        ' ｜ ' + h.message
      ));
    });
  }

  async function load() {
    if (busy || disposed) return;

    busy = true;
    message('事故情報を取得中…');
    render();

    try {
      const result = await api.load();

      if (disposed) return;

      data = result;
      view = Math.min(data.case.stage, 4);

      message('接続OK｜Supabaseから取得');

    } catch (error) {
      data = null;
      $('detail').hidden = true;
      message('取得失敗：' + error.message);

    } finally {
      busy = false;
      if (!disposed) render();
    }
  }

  async function saveTask(taskId, done) {
    if (busy || !data || disposed) return;

    busy = true;
    message('保存中…');
    render();

    try {
      const result = await api.saveTask(
        taskId,
        done,
        Number(data.case.version)
      );

      if (disposed) return;

      data = result;
      message('保存成功｜最新情報取得済み');

    } catch (error) {
      message('保存結果を確認できません：' +
              error.message);

      try {
        data = await api.load();
      } catch {
        data = null;
        $('detail').hidden = true;
      }

    } finally {
      busy = false;
      if (!disposed) render();
    }
  }

  $('reload').onclick = load;

  const { data: listener } =
    gfClient.auth.onAuthStateChange(event => {
      if (event === 'SIGNED_OUT') {
        data = null;
        disposed = true;
        $('detail').hidden = true;
        message('スタッフ認証が終了しました');
      }
    });

  void load();

  return {
    destroy() {
      disposed = true;
      listener.subscription.unsubscribe();
      root.replaceChildren();
    }
  };
}
