// Asks the background worker to do something: send('add', { url }) → the result, or throws with a message for the user.
export async function send(cmd, args = {}) {
  const res = await chrome.runtime.sendMessage({ cmd, ...args });
  if (!res?.ok) throw new Error(res?.error ?? 'Something went wrong. Try again.');
  return res.data;
}
