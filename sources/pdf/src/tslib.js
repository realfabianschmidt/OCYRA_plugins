// pdf-lib's helpers with one change: every asynchronous step starts on an empty stack. Started
// inside each other, as tslib does it, they do not fit the 256 KiB a guest has.
export * from 'tslib-original';
export async function __awaiter(self, args, _promise, body) {
  await undefined;
  const steps = body.apply(self, args ?? []);
  for (let step = steps.next(); ;) {
    if (step.done) return step.value;
    let value;
    try { value = await step.value; } catch (error) { step = steps.throw(error); continue; }
    step = steps.next(value);
  }
}
