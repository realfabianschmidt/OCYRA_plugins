export class Refusal extends Error {
  constructor(code, location) {
    super(code);
    this.code = code;
    this.location = location;
  }
}
export const refuse = (code = 'unsupported_input', location) => { throw new Refusal(code, location); };
