// The native build has no named export: linked as an ES module, the named import fails;
// compiled to CommonJS, it reads undefined and the default's property is used.
class Emitter {}
export default { Emitter };
