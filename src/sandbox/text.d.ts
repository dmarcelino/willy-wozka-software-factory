/** Programs for inside a sandbox. They become part of the factory's own program. */
declare module '*.py' {
  const text: string;
  export default text;
}
declare module '*.sh' {
  const text: string;
  export default text;
}
