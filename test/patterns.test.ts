import assert from 'node:assert/strict';
import { test } from 'node:test';
import { snapshot } from './helpers.ts';

/** Exemples écrits comme dans un manuel, chacun dans un langage : le pattern attendu doit sortir. */
const CASES: [pattern: string, file: string, src: string][] = [
  [
    'Singleton',
    'A.java',
    `public class Config { private static final Config INSTANCE = new Config(); private Config() {} public static Config getInstance() { return INSTANCE; } public String get(String k) { return k; } }`,
  ],
  [
    'Singleton',
    'a.ts',
    `export class Db { private static instance: Db; private constructor() {} static get(): Db { if (!Db.instance) Db.instance = new Db(); return Db.instance; } q(): void {} }`,
  ],
  [
    'Singleton',
    'src/lib.rs',
    `use std::sync::OnceLock;\npub struct Registry { n: u32 }\nstatic REG: OnceLock<Registry> = OnceLock::new();\nimpl Registry { pub fn global() -> &'static Registry { REG.get_or_init(|| Registry { n: 0 }) } }`,
  ],
  [
    'Factory Method',
    'A.java',
    `interface Button { void render(); } class WinButton implements Button { public void render() {} } class WebButton implements Button { public void render() {} }
abstract class Dialog { abstract Button createButton(); void show() { Button b = createButton(); b.render(); } } class WinDialog extends Dialog { Button createButton() { return new WinButton(); } } class WebDialog extends Dialog { Button createButton() { return new WebButton(); } }`,
  ],
  [
    'Abstract Factory',
    'a.ts',
    `export interface Button { paint(): void } export interface Checkbox { tick(): void }
class MacButton implements Button { paint() {} } class MacCheckbox implements Checkbox { tick() {} } class WinButton implements Button { paint() {} } class WinCheckbox implements Checkbox { tick() {} }
export interface GuiFactory { createButton(): Button; createCheckbox(): Checkbox }
export class MacFactory implements GuiFactory { createButton(): Button { return new MacButton(); } createCheckbox(): Checkbox { return new MacCheckbox(); } }
export class WinFactory implements GuiFactory { createButton(): Button { return new WinButton(); } createCheckbox(): Checkbox { return new WinCheckbox(); } }`,
  ],
  [
    'Builder',
    'src/lib.rs',
    `pub struct Server { host: String, port: u16 }\n#[derive(Default)]\npub struct ServerBuilder { host: String, port: u16 }\nimpl ServerBuilder {\n pub fn host(mut self, h: &str) -> Self { self.host = h.into(); self }\n pub fn port(mut self, p: u16) -> Self { self.port = p; self }\n pub fn build(self) -> Server { Server { host: self.host, port: self.port } }\n}`,
  ],
  [
    'Builder',
    'A.java',
    `public class Pizza { private final int size; private Pizza(Builder b) { this.size = b.size; } public static class Builder { private int size; private boolean cheese; public Builder size(int s) { this.size = s; return this; } public Builder cheese(boolean c) { this.cheese = c; return this; } public Pizza build() { return new Pizza(this); } } }`,
  ],
  [
    'Prototype',
    'a.ts',
    `export interface Shape { clone(): Shape } export class Circle implements Shape { constructor(private r: number) {} clone(): Shape { return new Circle(this.r); } } export class Rect implements Shape { constructor(private w: number) {} clone(): Shape { return new Rect(this.w); } }`,
  ],
  [
    'Adapter',
    'A.java',
    `interface Logger { void log(String m); } class LegacyWriter { void writeLine(int level, String text) {} } class LegacyLoggerAdapter implements Logger { private final LegacyWriter writer; LegacyLoggerAdapter(LegacyWriter w) { this.writer = w; } public void log(String m) { writer.writeLine(1, m); } }`,
  ],
  [
    'Bridge',
    'A.java',
    `interface Device { void on(); void volume(int v); } class Tv implements Device { public void on() {} public void volume(int v) {} } class Radio implements Device { public void on() {} public void volume(int v) {} }
abstract class Remote { protected Device device; Remote(Device d) { device = d; } abstract void toggle(); } class BasicRemote extends Remote { BasicRemote(Device d) { super(d); } void toggle() { device.on(); } } class LoudRemote extends Remote { LoudRemote(Device d) { super(d); } void toggle() { device.on(); device.volume(10); } }`,
  ],
  [
    'Composite',
    'a.ts',
    `export interface Node { size(): number } export class File implements Node { constructor(private n: number) {} size() { return this.n; } } export class Folder implements Node { private children: Node[] = []; add(n: Node) { this.children.push(n); } size(): number { return this.children.reduce((a, c) => a + c.size(), 0); } }`,
  ],
  [
    'Composite',
    'src/lib.rs',
    `pub trait Widget { fn draw(&self); }\npub struct Label;\nimpl Widget for Label { fn draw(&self) {} }\npub struct Panel { children: Vec<Box<dyn Widget>> }\nimpl Panel { pub fn add(&mut self, w: Box<dyn Widget>) { self.children.push(w); } }\nimpl Widget for Panel { fn draw(&self) { for c in &self.children { c.draw(); } } }`,
  ],
  [
    'Decorator',
    'src/lib.rs',
    `pub trait Source { fn read(&self) -> String; }\npub struct FileSource;\nimpl Source for FileSource { fn read(&self) -> String { String::new() } }\npub struct UpperSource { inner: Box<dyn Source> }\nimpl Source for UpperSource { fn read(&self) -> String { self.inner.read().to_uppercase() } }\npub struct TrimSource { inner: Box<dyn Source> }\nimpl Source for TrimSource { fn read(&self) -> String { self.inner.read().trim().to_string() } }`,
  ],
  [
    'Facade',
    'a.ts',
    `class Codec { decode(f: string) { return f; } } class Mixer { mix(f: string) { return f; } } class Bitrate { read(f: string) { return f; } } class Writer { write(f: string) { return f; } }
export class VideoFacade { private codec = new Codec(); private mixer = new Mixer(); private bitrate = new Bitrate(); private writer = new Writer(); convert(f: string) { const a = this.codec.decode(f); const b = this.bitrate.read(a); const c = this.mixer.mix(b); return this.writer.write(c); } }`,
  ],
  [
    'Flyweight',
    'A.java',
    `import java.util.*; class Glyph { private final char c; Glyph(char c) { this.c = c; } void draw(int x) {} } class GlyphFactory { private final Map<Character, Glyph> cache = new HashMap<>(); Glyph get(char c) { return cache.computeIfAbsent(c, k -> new Glyph(k)); } }`,
  ],
  [
    'Proxy',
    'a.ts',
    `export interface Image { show(): void } export class RealImage implements Image { constructor(p: string) {} show() {} } export class LazyImage implements Image { private real?: RealImage; constructor(private p: string) {} show() { if (!this.real) this.real = new RealImage(this.p); this.real.show(); } }`,
  ],
  [
    'Chain of Responsibility',
    'A.java',
    `abstract class Handler { private Handler next; Handler setNext(Handler n) { this.next = n; return n; } void handle(String r) { if (next != null) next.handle(r); } } class AuthHandler extends Handler { void handle(String r) { super.handle(r); } } class RateHandler extends Handler { void handle(String r) { super.handle(r); } }`,
  ],
  [
    'Command',
    'a.ts',
    `export interface Command { execute(): void; undo(): void } export class Paste implements Command { constructor(private t: string) {} execute() {} undo() {} } export class Cut implements Command { execute() {} undo() {} } export class History { private done: Command[] = []; run(c: Command) { c.execute(); this.done.push(c); } back() { this.done.pop()?.undo(); } }`,
  ],
  [
    'Interpreter',
    'src/lib.rs',
    `pub trait Expr { fn eval(&self) -> i64; }\npub struct Num(i64);\nimpl Expr for Num { fn eval(&self) -> i64 { self.0 } }\npub struct Add { left: Box<dyn Expr>, right: Box<dyn Expr> }\nimpl Expr for Add { fn eval(&self) -> i64 { self.left.eval() + self.right.eval() } }\npub struct Mul { left: Box<dyn Expr>, right: Box<dyn Expr> }\nimpl Expr for Mul { fn eval(&self) -> i64 { self.left.eval() * self.right.eval() } }`,
  ],
  [
    'Iterator',
    'src/lib.rs',
    `pub struct Counter { n: u32 }\nimpl Iterator for Counter { type Item = u32; fn next(&mut self) -> Option<u32> { self.n += 1; Some(self.n) } }`,
  ],
  [
    'Mediator',
    'A.java',
    `interface ChatMediator { void send(String m, User from); } class ChatRoom implements ChatMediator { private final java.util.List<User> users = new java.util.ArrayList<>(); void join(User u) { users.add(u); } public void send(String m, User from) { for (User u : users) u.receive(m); } }
abstract class User { protected ChatMediator mediator; User(ChatMediator m) { mediator = m; } void say(String m) { mediator.send(m, this); } abstract void receive(String m); } class Admin extends User { Admin(ChatMediator m) { super(m); } void receive(String m) {} } class Guest extends User { Guest(ChatMediator m) { super(m); } void receive(String m) {} }`,
  ],
  [
    'Memento',
    'a.ts',
    `export class Snapshot { constructor(private readonly text: string) {} getText() { return this.text; } } export class Editor { private text = ''; save(): Snapshot { return new Snapshot(this.text); } restore(s: Snapshot) { this.text = s.getText(); } } export class History { private stack: Snapshot[] = []; push(s: Snapshot) { this.stack.push(s); } }`,
  ],
  [
    'Observer',
    'A.java',
    `import java.util.*; interface Listener { void update(String e); } class Mail implements Listener { public void update(String e) {} } class Log implements Listener { public void update(String e) {} } class Store { private final List<Listener> listeners = new ArrayList<>(); void subscribe(Listener l) { listeners.add(l); } void unsubscribe(Listener l) { listeners.remove(l); } void publish(String e) { for (Listener l : listeners) l.update(e); } }`,
  ],
  [
    'State',
    'a.ts',
    `interface State { press(p: Player): void } class Playing implements State { press(p: Player) { p.setState(new Paused()); } } class Paused implements State { press(p: Player) { p.setState(new Playing()); } } export class Player { private state: State = new Paused(); setState(s: State) { this.state = s; } press() { this.state.press(this); } }`,
  ],
  [
    'Strategy',
    'src/lib.rs',
    `pub trait Compression { fn compress(&self, d: &[u8]) -> Vec<u8>; }\npub struct Zip;\nimpl Compression for Zip { fn compress(&self, d: &[u8]) -> Vec<u8> { d.to_vec() } }\npub struct Gzip;\nimpl Compression for Gzip { fn compress(&self, d: &[u8]) -> Vec<u8> { d.to_vec() } }\npub struct Archiver { algo: Box<dyn Compression> }\nimpl Archiver { pub fn new(algo: Box<dyn Compression>) -> Self { Self { algo } } pub fn run(&self, d: &[u8]) -> Vec<u8> { self.algo.compress(d) } }`,
  ],
  [
    'Template Method',
    'A.java',
    `abstract class Report { final void produce() { load(); format(); send(); } abstract void load(); abstract void format(); void send() {} } class Pdf extends Report { void load() {} void format() {} } class Csv extends Report { void load() {} void format() {} }`,
  ],
  [
    'Visitor',
    'A.java',
    `interface Shape { void accept(Visitor v); } class Dot implements Shape { public void accept(Visitor v) { v.visitDot(this); } } class Circle implements Shape { public void accept(Visitor v) { v.visitCircle(this); } } interface Visitor { void visitDot(Dot d); void visitCircle(Circle c); } class Exporter implements Visitor { public void visitDot(Dot d) {} public void visitCircle(Circle c) {} }`,
  ],
];

const manifest = (file: string): Record<string, string> =>
  file.endsWith('.rs') ? { 'Cargo.toml': '[package]\nname = "x"\nversion = "0.1.0"\n' } : {};

for (const [pattern, file, source] of CASES)
  test(`${pattern} reconnu (${file.split('.').pop()})`, async () => {
    const analysis = await snapshot({ ...manifest(file), [file]: source });
    const foundPattern = analysis.patterns.find((otherPattern) => otherPattern.pattern === pattern);

    assert.ok(
      foundPattern,
      `trouvé : ${analysis.patterns.map((pattern) => `${pattern.pattern}:${pattern.subject}`).join(', ') || 'rien'}`,
    );

    assert.ok(
      foundPattern.roles.length && foundPattern.evidence.length && foundPattern.usage.length,
      'fiche complète',
    );
  });

test('du code ordinaire ne déclenche aucun pattern GoF', async () => {
  const analysis = await snapshot({
    'a.ts': `export interface User { id: string; name: string } export class UserService { constructor(private api: Api) {} find(id: string) { return this.api.get(id); } } export class Api { get(id: string): string { return id; } } export const total = (xs: number[]) => xs.reduce((a, b) => a + b, 0);`,
    'B.java': `import java.util.*; class Cart { private final List<Item> items = new ArrayList<>(); void add(Item i) { items.add(i); } int total() { int t = 0; for (Item i : items) t += i.price(); return t; } } record Item(String name, int price) {}`,
  });

  assert.deepEqual(
    analysis.patterns.map((pattern) => `${pattern.pattern}:${pattern.subject}`),
    [],
  );
});

test('un identifiant qui existe sur Object.prototype ne fait pas échouer l’analyse', async () => {
  const analysis = await snapshot({
    'A.java': `class A { Object constructor; String toString(A o) { return o.toString() + hasOwnProperty(o).valueOf(); } }`,
    'b.ts': `const constructor = 1; export function valueOf(x: { toString(): string }) { return x.toString() + constructor; }`,
  });

  assert.equal(analysis.types.length, 1);
});
