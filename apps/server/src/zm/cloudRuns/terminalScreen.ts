/**
 * The text a terminal would show after a program's output, for reading a TUI's screen. A TUI
 * repaints with cursor moves and erases, so its raw byte stream has words split by escapes and
 * stale frames; only the reassembled screen says what a person would see. It tracks the cursor
 * and cell text, not colours or wide characters, which reading a screen never needs.
 */

const BLANK = " ";
const TAB_STOP = 8;

const clamp = (value: number, low: number, high: number) => Math.min(Math.max(value, low), high);

export class TerminalScreen {
  private rows: Array<Array<string>>;
  private row = 0;
  private col = 0;
  private saved = { row: 0, col: 0 };
  /** The unfinished tail of an escape sequence a chunk ended in the middle of. */
  private carry = "";

  readonly cols: number;
  readonly height: number;

  constructor(cols: number, height: number) {
    this.cols = cols;
    this.height = height;
    this.rows = Array.from({ length: height }, () => this.blankRow());
  }

  private blankRow() {
    return Array.from({ length: this.cols }, () => BLANK);
  }

  /** The screen's lines, right-trimmed, without the empty ones below the last. */
  lines(): ReadonlyArray<string> {
    const lines = this.rows.map((cells) => cells.join("").trimEnd());
    while (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
    return lines;
  }

  text(): string {
    return this.lines().join("\n");
  }

  write(data: string): void {
    const input = this.carry + data;
    this.carry = "";
    const chars = Array.from(input);
    let index = 0;
    while (index < chars.length) {
      const char = chars[index]!;
      if (char !== "\u001b") {
        this.control(char);
        index += 1;
        continue;
      }
      const end = this.escapeEnd(chars, index);
      if (end === null) {
        this.carry = chars.slice(index).join("");
        return;
      }
      this.escape(chars.slice(index + 1, end));
      index = end;
    }
  }

  /** Where the escape starting at `start` ends (exclusive), or null when the chunk cut it off. */
  private escapeEnd(chars: ReadonlyArray<string>, start: number): number | null {
    const kind = chars[start + 1];
    if (kind === undefined) return null;
    if (kind === "[") {
      for (let index = start + 2; index < chars.length; index += 1) {
        const code = chars[index]!.charCodeAt(0);
        if (code >= 0x40 && code <= 0x7e) return index + 1;
      }
      return null;
    }
    if (kind === "]" || kind === "P" || kind === "^" || kind === "_" || kind === "X") {
      for (let index = start + 2; index < chars.length; index += 1) {
        if (chars[index] === "\u0007") return index + 1;
        if (chars[index] === "\u001b") {
          return chars[index + 1] === undefined ? null : index + 2;
        }
      }
      return null;
    }
    if (kind === "(" || kind === ")" || kind === "*" || kind === "+" || kind === "#") {
      return chars[start + 2] === undefined ? null : start + 3;
    }
    return start + 2;
  }

  private escape(body: ReadonlyArray<string>) {
    const kind = body[0]!;
    if (kind === "[") {
      this.csi(body.slice(1, -1).join(""), body[body.length - 1]!);
    } else if (kind === "7") {
      this.saved = { row: this.row, col: this.col };
    } else if (kind === "8") {
      this.row = this.saved.row;
      this.col = this.saved.col;
    } else if (kind === "M") {
      this.moveUp(1);
    } else if (kind === "D") {
      this.lineFeed();
    } else if (kind === "E") {
      this.col = 0;
      this.lineFeed();
    } else if (kind === "c") {
      this.rows = Array.from({ length: this.height }, () => this.blankRow());
      this.row = 0;
      this.col = 0;
    }
  }

  private control(char: string) {
    if (char === "\r") this.col = 0;
    else if (char === "\n") this.lineFeed();
    else if (char === "\b") this.col = Math.max(this.col - 1, 0);
    else if (char === "\t")
      this.col = Math.min((Math.floor(this.col / TAB_STOP) + 1) * TAB_STOP, this.cols - 1);
    else if (char >= " " && char !== "\u007f") this.print(char);
  }

  private print(char: string) {
    if (this.col >= this.cols) {
      this.col = 0;
      this.lineFeed();
    }
    this.rows[this.row]![this.col] = char;
    this.col += 1;
  }

  private lineFeed() {
    if (this.row === this.height - 1) {
      this.rows.shift();
      this.rows.push(this.blankRow());
    } else {
      this.row += 1;
    }
  }

  private moveUp(count: number) {
    this.row = Math.max(this.row - count, 0);
  }

  private csi(parameters: string, final: string) {
    // Private modes (`?25h`, `>4m`, `<u`) change how the terminal behaves, never what it shows.
    if (/^[?<>=]/.test(parameters)) return;
    const numbers = parameters.split(";").map((part) => (part === "" ? 0 : Number(part) || 0));
    const first = numbers[0] ?? 0;
    const count = Math.max(first, 1);
    const cells = this.rows[this.row]!;
    switch (final) {
      case "A":
        return this.moveUp(count);
      case "B":
        this.row = Math.min(this.row + count, this.height - 1);
        return;
      case "C":
        this.col = Math.min(this.col + count, this.cols - 1);
        return;
      case "D":
        this.col = Math.max(this.col - count, 0);
        return;
      case "E":
        this.row = Math.min(this.row + count, this.height - 1);
        this.col = 0;
        return;
      case "F":
        this.moveUp(count);
        this.col = 0;
        return;
      case "G":
        this.col = clamp(count - 1, 0, this.cols - 1);
        return;
      case "d":
        this.row = clamp(count - 1, 0, this.height - 1);
        return;
      case "H":
      case "f":
        this.row = clamp(Math.max(numbers[0] ?? 0, 1) - 1, 0, this.height - 1);
        this.col = clamp(Math.max(numbers[1] ?? 0, 1) - 1, 0, this.cols - 1);
        return;
      case "J":
        if (first === 0) {
          cells.fill(BLANK, this.col);
          for (let row = this.row + 1; row < this.height; row += 1)
            this.rows[row] = this.blankRow();
        } else if (first === 1) {
          cells.fill(BLANK, 0, this.col + 1);
          for (let row = 0; row < this.row; row += 1) this.rows[row] = this.blankRow();
        } else {
          this.rows = Array.from({ length: this.height }, () => this.blankRow());
        }
        return;
      case "K":
        if (first === 0) cells.fill(BLANK, this.col);
        else if (first === 1) cells.fill(BLANK, 0, this.col + 1);
        else cells.fill(BLANK);
        return;
      case "X":
        cells.fill(BLANK, this.col, this.col + count);
        return;
      case "@":
        cells.splice(this.col, 0, ...Array.from({ length: count }, () => BLANK));
        cells.length = this.cols;
        return;
      case "P":
        cells.splice(this.col, count);
        while (cells.length < this.cols) cells.push(BLANK);
        return;
      case "L":
        this.rows.splice(this.row, 0, ...Array.from({ length: count }, () => this.blankRow()));
        this.rows.length = this.height;
        return;
      case "M":
        this.rows.splice(this.row, count);
        while (this.rows.length < this.height) this.rows.push(this.blankRow());
        return;
      case "s":
        this.saved = { row: this.row, col: this.col };
        return;
      case "u":
        this.row = this.saved.row;
        this.col = this.saved.col;
        return;
      default:
      // Colours (m), modes, scroll regions: nothing a reader of the text needs.
    }
  }
}
