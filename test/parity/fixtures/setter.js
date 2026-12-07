// Valid JavaScript that TypeScript grammar refuses: a setter parameter with a default.
class S { set v(x = 1) { this.x = x; } }
export default S;
