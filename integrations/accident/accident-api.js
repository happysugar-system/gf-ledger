/**
 * GOLD FIRST ONE
 * 事故管理 Supabase 接続
 * 検証専用
 */

export function createAccidentAPI(client) {
  const RECEIPT_ID = 'ACC-20261201100000-a00001';

  if (!client || typeof client.rpc !== 'function') {
    throw new Error('既存のSupabase接続が必要です');
  }

  let busy = false;

  async function requireSession() {
    const { data, error } =
      await client.auth.getSession();

    if (error || !data?.session?.access_token) {
      throw new Error(
        'スタッフ認証を確認できません'
      );
    }

    return data.session;
  }

  async function load() {
    await requireSession();

    const { data, error } = await client.rpc(
      'gf_accident_read_test'
    );

    if (error) {
      throw new Error(error.message);
    }

    if (
      !data?.case ||
      data.case.receipt_id !== RECEIPT_ID ||
      !Array.isArray(data.tasks) ||
      data.tasks.length !== 12 ||
      !Array.isArray(data.history)
    ) {
      throw new Error(
        '検証事故データが一致しません'
      );
    }

    return data;
  }

  async function saveTask(taskId, done, version) {
    if (busy) {
      throw new Error('保存処理中です');
    }

    if (
      !Number.isInteger(taskId) ||
      typeof done !== 'boolean' ||
      !Number.isSafeInteger(version)
    ) {
      throw new Error('保存情報が不正です');
    }

    busy = true;

    try {
      await requireSession();

      const { error } = await client.rpc(
        'gf_accident_update_test',
        {
          p_task: taskId,
          p_done: done,
          p_version: version
        }
      );

      if (error) {
        throw new Error(error.message);
      }

      // 保存後は必ずDBから最新状態を取得
      return await load();

    } finally {
      busy = false;
    }
  }

  return Object.freeze({
    load,
    saveTask,
    isBusy: () => busy
  });
}
