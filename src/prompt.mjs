import readline from 'node:readline';

/**
 * Line-based prompts over one shared stdin reader, so piped answers ("1234\n\n") are never lost
 * between questions. In a terminal, anything typed while the tool was busy (e.g. an Enter pressed
 * during a download) is discarded instead of answering the next question.
 * ask() resolves to the answer, or null once stdin has ended.
 */
export function createPrompter({ input = process.stdin, output = process.stdout } = {}) {
  const interactive = Boolean(input.isTTY);
  const rl = readline.createInterface({ input, terminal: false });
  const queue = [];
  const waiters = [];
  let closed = false;

  rl.on('line', (line) => {
    const waiter = waiters.shift();
    if (!waiter) {
      queue.push(line);
      return;
    }
    // A terminal already echoed what was typed; piped answers are echoed so the transcript reads naturally.
    if (!interactive) output.write(`${line}\n`);
    waiter(line);
  });
  rl.on('close', () => {
    closed = true;
    while (waiters.length) waiters.shift()(null);
  });

  return {
    ask(question) {
      output.write(question);
      if (interactive) queue.length = 0;
      if (queue.length) {
        const line = queue.shift();
        output.write(`${line}\n`);
        return Promise.resolve(line);
      }
      if (closed) {
        output.write('\n');
        return Promise.resolve(null);
      }
      return new Promise((resolve) => waiters.push(resolve));
    },
    close() {
      rl.close();
    },
  };
}
