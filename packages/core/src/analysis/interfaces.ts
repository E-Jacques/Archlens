import { escapeAll } from '../text.ts';
import type {
  Arg,
  Call,
  Confidence,
  FileFacts,
  Fn,
  InterfacePoint,
  Project,
  ProjectLink,
  Str,
  TypeDecl,
  Annotation,
  Local,
} from '../model.ts';
import { Resolver } from './resolver.ts';
import type { SourceTree } from '../source/tree.ts';
import { head, type Index, type Resolved } from './index.ts';
import { projectOf } from './projects.ts';

/** Un segment d'adresse écrit en dur compte plus qu'un paramètre. */
const LITERAL_SEGMENT_SCORE = 3;
/** Note à partir de laquelle deux adresses sont sûrement la même. */
const SURE_MATCH = 4;
const MAX_PATH_DEPTH = 5;
const MAX_PROPAGATION_TURNS = 3;
/** `rabbitTemplate.convertAndSend(exchange, routingKey, message)`. */
const EXCHANGE_KEY_AND_MESSAGE = 3;

const FINAL_NAME = /([#\w]+)(\(\))?$/;
const QUERY_OR_FRAGMENT = /[?#].*$/;
const BRACED_PARAMETER = /\{[^{}]*\}/g;
const ANGLE_PARAMETER = /<[^<>/]*>/g;
const COLON_PARAMETER = /:\w+(\([^)]*\))?\??/g;
const WILDCARD = /\*\*?\w*/g;
const URL_WITH_HOST = /^(?:https?|lb|wss?):\/\/([^/?#]+)/;
const PORT = /:\d+$|:\{[^}]*\}$/;
const LEADING_PLACEHOLDER = /^\{[^}]*\}(?=\/|$|\{)/;
const BLANK = /\s/;
const LOCAL_HOST = /^(localhost|127\.|0\.0\.0\.0|\[?::1|\{)/;
const COLLECTION_TYPE = /\[\]|List|Set<|Vec|Array|Collection|Flux/;
const ESCAPED_SLASH = /\\\//g;
const END_ANCHOR = /\$$/;
const REGEX_GROUP = /\((?:\?:|\?<\w+>)?(?:\[[^\]]*\]|\\.|[^()])*\)[+*?]?/g;
const REGEX_TOKEN = /(?:\[[^\]]*\]|\\[dw]|\.)(?:[+*]|\{[\d,]+\})?/g;
const REPEATED_PLACEHOLDERS = /(\{\})+/g;
const PLAIN_WORD = /^[\w$]+$/;
const REGEX_CALL = /\.(test|exec)\(/;
const PATH_COMPARISON = /(?:path(?:name)?|url)\s*(?:(?<![!=])={2,3}|:)\s*(['"])(\/[^'"]*)\1/i;
const PATH_PREFIX_TEST = /(?:path(?:name)?|url)\.startsWith\((['"])(\/?[^'"]+\/)\1/i;
const ONLY_PLACEHOLDERS = /^\/(\{\}\/?)*$/;
const ABSOLUTE_URL = /^(https?|lb):/;
const TRAILING_SLASH = /\/$/;
const LEADING_SLASH = /^\//;
const METHOD_OPTION = /\?.*\bmethod:/;
const QUEUE_URL = /^https?:\/\/.*\//;
const ARN_PREFIX = /^arn:aws:\w+:[^:]*:[^:]*:/;
const OPENING_BRACE = /\{/;
const HTTP_MAPPING_ANNOTATION = /^(Get|Post|Put|Delete|Patch)(Mapping|Exchange)?$/;
const HTTP_CLIENT_ANNOTATION = /^(FeignClient|HttpExchange|RegisterRestClient)$/;
const NEST_CONTROLLER = /^Controller$/;
const SPRING_CONTROLLER = /^(RestController|Controller)$/;
const BASE_PATH_ANNOTATION = /^(RequestMapping|Path)$/;
const BODY_ANNOTATION = /^(RequestBody|Body|Payload)$/;
const REQUEST_METHOD = /RequestMethod\.(\w+)/;
const JAXRS_METHOD = /^(GET|POST|PUT|DELETE|PATCH|HEAD)$/;
const RETROFIT_PACKAGE = /^retrofit2/;
const NEST_ROUTE_DECORATOR = /^(Get|Post|Put|Delete|Patch|All)$/;
const REACTIVE_CHANNEL_ANNOTATION = /^(Incoming|Outgoing)$/;
const NEST_MESSAGE_PATTERN = /^(MessagePattern|EventPattern)$/;
const NEST_TRANSPORT = /Transport\.(\w+)/;
const LEADING_IDENTIFIER = /^[\w$]+/;
const WEB_PACKAGE = /^(express|fastify|hono|koa|@koa\/router|koa-router|@fastify|hono\/)/;

const HTTP_CLIENT_PACKAGE =
  /^(axios|got|ky|undici|node-fetch|superagent|@angular\/common\/http|@nestjs\/axios|node:https?|https?)$/;

const ROUTER_CREATION = /\b(express|Router|fastify|Fastify|Hono|Koa|KoaRouter)\s*(<[^>]*>)?\(/;
const ROUTER_TYPE = /Router|Express|Application|FastifyInstance|Hono/;
const ROUTER_NAME = /^(app|router|server|fastify|\w*[rR]outer|\w*App)$/;
const AXIOS = /^axios$/i;
const AXIOS_CREATION = /^axios\.create/i;
const ROUTE_CALL = /\.route\((['"`])(.*?)\1\)/;
const LEADING_WORD = /^\w+/;
const ROUTE_PATH = /^(\/|\*|$|\{)/;
const FASTIFY_PACKAGE = /fastify/;
const HONO_PACKAGE = /^hono/;
const KOA_PACKAGE = /koa/;
const HANDLER_REFERENCE = /^[\w.]+$/;
const HTTP_CLIENT_TYPE = /HttpClient|HttpService|Axios|Got\b/;
const HTTP_CLIENT_NAME = /^(axios|got|ky|superagent|request|undici)$|[hH]ttp|[aA]xios/;
const NEST_HTTP_SERVICE = /HttpService/;
const ANGULAR_HTTP_CLIENT = /HttpClient/;
const AXIOS_NAME = /axios/i;
const HTTP_CLIENT_FUNCTION = /^(axios|got|ky)$/;
const ROUTER_MOUNT = /^(use|register|route)$/;
const LEADING_REFERENCE = /^([\w$]+)/;
const INLINE_FUNCTION = /=>|^function/;
const KAFKA_PACKAGE = /kafka/i;
const KAFKA_CLIENT_NAME = /producer|consumer/i;
const NEST_CLIENT_METHOD = /^(emit|send)$/;
const NEST_CLIENT_TYPE = /Client(Kafka|Proxy|RMQ|Nats)/;
const AMQP_PACKAGE = /^amqplib/;
const NATS_PACKAGE = /^nats$|^@nats-io/;
const NATS_METHOD = /^(publish|request|subscribe)$/;
const REDIS_PACKAGE = /^i?oredis$|^redis$/;
const REDIS_PUBSUB_METHOD = /^p?(publish|subscribe)$/i;
const PUBLISH_METHOD = /publish/i;
const MQTT_PACKAGE = /^mqtt/;
const PUBSUB_METHOD = /^(publish|subscribe)$/;
const BULL_PACKAGE = /^bull(mq)?$/;
const BULL_CLASS = /^(Queue|Worker)$/;
const SQS_COMMAND = /^(SendMessage|SendMessageBatch|ReceiveMessage)Command$/;
const NODE_HTTP_PACKAGE = /^(node:)?https?2?$/;
const KAFKA_STREAMS_PACKAGE = /kafka\.streams/;
const HTTP_METHOD_CONSTANT = /HttpMethod\./;
const REST_TEMPLATE_VOID_METHOD = /^(put|delete)$/;
const REST_CLIENT_NAME = /rest/i;
const WEB_CLIENT_CHAIN = /\.(get|post|put|delete|patch|head)\(\)$|\.method\(HttpMethod\.\w+\)$/;
const WEB_CLIENT_METHOD = /\.(get|post|put|delete|patch|head)\(\)$/;
const WEB_CLIENT_METHOD_CONSTANT = /HttpMethod\.(\w+)\)$/;
const JAVA_NET_PACKAGE = /^java\.net/;
const JAVA_HTTP_REQUEST = /HttpRequest/;
const JAVA_REQUEST_METHOD = /^(GET|POST|PUT|DELETE|method)$/;
const OKHTTP_PACKAGE = /okhttp3/;
const LOWERCASE_HTTP_METHOD = /^(get|post|put|delete|patch)$/;
const REQUEST_BUILDER = /Builder|builder/;
const KAFKA_TEMPLATE_TYPE = /KafkaTemplate|KafkaOperations/;
const LEADING_K = /^k/;
const KAFKA_CLIENTS_PACKAGE = /kafka\.clients/;
const TEMPLATE_SEND_METHOD = /^(convertAndSend|convertSendAndReceive|send)$/;
const RABBIT_TYPE = /Rabbit|Amqp/i;
const JMS_TYPE = /Jms/i;
const SEND_PREFIX = /^send/;
const SQS_TEMPLATE_TYPE = /SqsTemplate/;
const RUST_MACRO_WEB_PACKAGE = /^(actix_web|rocket)/;
const RUST_MACRO_WEB_PATH = /actix_web::|rocket::/;
const ROCKET_PACKAGE = /^rocket/;
const RUST_WEB_PACKAGE = /^(axum|actix_web|rocket|poem)/;
const RUST_HTTP_CLIENT_PACKAGE = /^(reqwest|ureq|surf)/;
const RUST_HTTP_CLIENT_CALL = /^(reqwest|ureq|surf)\b/;
const ACTIX_SCOPE = /^(?:web::)?scope\("([^"]*)"\)/;
const ACTIX_RESOURCE = /^(?:web::)?resource\("([^"]*)"\)/;
const AXUM_METHOD_HANDLER = /\b(get|post|put|delete|patch|any)\s*(?:\(\)\s*\.to)?\s*\(\s*([\w:]*)/g;
const ACTIX_PACKAGE = /^actix/;
const RUST_ROUTER_MOUNT = /^(nest|merge|service|configure|mount|nest_service)$/;
const RUST_PREFIXED_MOUNT = /^(nest|mount|nest_service)$/;
const WORDS = /\w+/g;
const RUST_ROUTER_WORD = /^(routes|web|Router|new|scope)$/;
const MODULE_FUNCTION = /(\w+)::\w+(\(|$)/;
const RUST_HTTP_CLIENT_NAME = /client|http|reqwest|ureq|surf|agent/i;
const SLASH_OR_BRACE = /\/|\{/;
const UREQ_CRATE = /ureq/;
const RUST_METHOD_CONSTANT = /Method::/;
const RDKAFKA_RECORD = /^(FutureRecord|BaseRecord)/;
const RDKAFKA_CRATE = /rdkafka/;
const LAPIN_CRATE = /^lapin/;
const NATS_CRATE = /nats/;
const RUST_NATS_METHOD = /^(publish|request|subscribe|queue_subscribe)$/;
const SUBSCRIBE_METHOD = /subscribe/;
const REDIS_CRATE = /^redis/;
const AMQP_PUBLISH_METHOD = /^(publish|basic_publish)$/;
const AMQP_CONSUME_METHOD = /^(consume|basic_consume)$/;
const AMQP_BIND_METHOD = /^(bindQueue|queue_bind)$/;
const NEW_TYPE = /^new (\w+)/;
const JSON_PARAMETER = /\bJson\s*</;
const JSON_RETURN = /Json\s*</;
const JSON_RETURN_CONTENT = /Json\s*<([\s\S]*)>/;
const LINE_COMMENT = /\/\/[^\n]*/g;
const BLOCK_COMMENT = /\/\*[\s\S]*?\*\//g;
const NOT_NEW_LINE = /[^\n]/g;
const PROTO_PACKAGE = /^\s*package\s+([\w.]+)/m;
const PROTO_SERVICE = /\bservice\s+(\w+)\s*\{/g;
const PROTO_RPC = /rpc\s+(\w+)\s*\(([^)]*)\)\s*returns\s*\(([^)]*)\)/g;
const GRPC_BASE_CLASS = /(\w+)ImplBase$/;
const GRPC_STUB_FACTORY = /^new(Blocking|Future|BlockingV2)?Stub$/;
const GRPC_CLASS = /(\w+)Grpc$/;
const GRPC_NODE_CLIENT = /(\w+)Client$/;
const RUST_CLIENT_CONSTRUCTOR = /^(connect|new)$/;
const GRPC_RUST_CLIENT = /(\w+)Client(::<.*>)?$/;
const NEST_GRPC_SERVICE = /(\w+?)(Service)?(\.service)?$/;
const SERVICE_SUFFIX = /\.service$/;
const ONLY_ROOT_OR_PLACEHOLDERS = /^(\/\{\})*\/?$/;
const NON_WORD = /\W/g;
const URL_PARAMETER_NAME = /path|url|uri|endpoint|href|route|resource/i;
const STRING_OR_UNTYPED = /^(string.*|)$/;
const CAMEL_CASE_BOUNDARY = /([a-z\d])([A-Z])/g;
const NON_ALPHANUMERIC = /[^a-z\d]+/;
const PLURAL_S = /s$/;
const TOPIC_SEPARATOR = /[./]/;
const REGEX_SPECIAL = /[^\w-]/g;

interface Site {
  file: FileFacts;
  fn: Fn;
  type?: TypeDecl;
}
const VERBS = /^(get|post|put|delete|patch|head|options)$/;
const lastId = (s: string | undefined) => (s ? (FINAL_NAME.exec(s)?.[1] ?? '') : '');

// ---------------------------------------------------------------- Chemins HTTP

/** `/users/:id`, `/users/{id:\\d+}`, `/users/<id>` → `/users/{}` */
export function normPath(p: string): string {
  const s = p
    .replace(QUERY_OR_FRAGMENT, '')
    .replace(BRACED_PARAMETER, '{}')
    .replace(ANGLE_PARAMETER, '{}')
    .replace(COLON_PARAMETER, '{}')
    .replace(WILDCARD, '*');

  return '/' + s.split('/').filter(Boolean).join('/') || '/';
}

const joinPath = (...p: string[]) => '/' + p.join('/').split('/').filter(Boolean).join('/');

/** Score de correspondance route ↔ appel ; 0 si incompatible. */
export function matchPath(route: string, call: string): number {
  const r = route.split('/').filter(Boolean);
  const c = call.split('/').filter(Boolean);
  let score = 1;

  for (let i = 0; i < r.length; i++) {
    if (r[i] === '*') return score;
    if (c[i] === undefined) return 0;
    if (r[i] === c[i]) score += r[i] === '{}' ? 1 : LITERAL_SEGMENT_SCORE;
    else if (r[i] === '{}') score += 1;
    else return 0;
  }

  return r.length === c.length ? score : 0;
}

function parseUrl(r: Resolved): { path: string; host?: string; hints: string[] } | undefined {
  let v = r.value.trim();
  let host: string | undefined;
  const m = URL_WITH_HOST.exec(v);

  if (m) {
    host = m[1].replace(PORT, '');
    v = v.slice(m[0].length);
  } else v = v.replace(LEADING_PLACEHOLDER, '');

  if (!v.startsWith('/')) {
    if (BLANK.test(v)) return undefined;
    v = '/' + v;
  }

  const local = host && LOCAL_HOST.test(host);

  return { path: normPath(v), host: local ? undefined : host, hints: [...new Set(r.lead ?? r.hints)] };
}

// ---------------------------------------------------------------- Contrats

const WRAPPERS =
  /^(ResponseEntity|Promise|Json|Result|Optional|Mono|Flux|List|Set|Map|Vec|Array|Option|HttpResponse|Observable|impl|String|Page)$/;

function shapeOf(
  ix: Index,
  text: string | undefined,
  from: TypeDecl | FileFacts,
  prefix: string,
  depth = 0,
  out: Record<string, string> = {},
): Record<string, string> {
  const file = 'file' in from ? from.file : from.path;
  const t = ix.typeIn(text, { file });

  if (!t || depth > 2) return out;
  for (const v of t.variants) out[`${prefix}.${v}`] = 'variante';

  for (const f of t.fields) {
    if (f.isStatic || f.name === '=') continue;
    const many = COLLECTION_TYPE.test(f.type);
    const key = `${prefix}.${f.name}${many ? '[]' : ''}`;

    out[key] = f.type;
    if (ix.typeIn(f.type, t) !== t) shapeOf(ix, f.type, t, key, depth + 1, out);
  }

  return out;
}

// ---------------------------------------------------------------- Routes montées par préfixe

interface Scope {
  file: string;
  start: number;
  vars: string[];
}
interface Mount extends Scope {
  prefix: string;
  target: { file: string; names: string[]; range?: [number, number] };
}

function prefixes(mounts: Mount[], s: Scope, depth = 0): string[] {
  if (depth > MAX_PATH_DEPTH) return [''];

  const hit = mounts.filter((m) => {
    const t = m.target;

    if (t.file !== s.file) return false;
    if (t.range && s.start > t.range[0] && s.start < t.range[1]) return true;

    return t.names.some((n) => s.vars.includes(n)) && !(m.file === s.file && m.start === s.start);
  });

  return hit.length
    ? [...new Set(hit.flatMap((m) => prefixes(mounts, m, depth + 1).map((p) => joinPath(p, m.prefix))))]
    : [''];
}

// ---------------------------------------------------------------- Extraction

/** Un endroit du code où un point d'interface est écrit. Un même point peut en avoir plusieurs. */
export interface PointSite {
  key: string;
  file: FileFacts;
  fn: Fn;
  type?: TypeDecl;
  call?: Call;
  /** Fonction désignée par la route. */ target?: { file: FileFacts; fn: Fn };
  /** La branche qui répond, quand une seule fonction répond à toutes les routes. */ range?: [number, number];
}

const VERB = 'GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS';

/** `/^GET \\/vue\\/([0-9a-f]+)$/` → `/vue/{}` */
function fromRegex(src: string): string {
  let s = src.replace(ESCAPED_SLASH, '/').replace(END_ANCHOR, '');

  for (let was = ''; was !== s;) {
    was = s;
    s = s.replace(REGEX_GROUP, '{}');
  }

  return s.replace(REGEX_TOKEN, '{}').replace(REPEATED_PLACEHOLDERS, '{}');
}

/** Routes qu'un serveur sans framework reconnaît lui-même : `if (route === 'GET /api/dossier')`, `if (path.startsWith('/files/'))`. */
function written(fn: Fn): { method: string; path: string; line: number; range: [number, number] }[] {
  const out: ReturnType<typeof written> = [];

  for (const f of fn.flows) {
    if (f.kind !== 'si' || !f.label) continue;
    const l = f.label;

    const put = (method: string, path: string) =>
      out.push({ method, path, line: f.line ?? fn.line, range: [f.start, f.end] });

    const both = new RegExp(`(?:(?<![!=])={2,3}|^[\\w.$]+ :)\\s*(['"\`])(${VERB}) (/[^'"\`]*)\\1`).exec(l);

    if (both) {
      put(both[2], both[3]);
      continue;
    }

    const re = PLAIN_WORD.test(l) ? fn.locals[l]?.text : REGEX_CALL.test(l) ? l : undefined;
    const hit = re && new RegExp(`^/\\^(?:(${VERB}) )?(\\\\/.*?)\\$?/[a-z]*\\.(?:exec|test)\\(`).exec(re);

    if (hit) {
      put(hit[1] ?? 'ANY', fromRegex(hit[2]));
      continue;
    }

    const method =
      new RegExp(`method\\s*(?<![!=])={2,3}\\s*['"](${VERB})['"]`, 'i').exec(l)?.[1] ??
      (fn.name === 'shouldInterceptRequest' ? 'GET' : 'ANY');

    const same = PATH_COMPARISON.exec(l);
    const start = PATH_PREFIX_TEST.exec(l);

    if (same) put(method, same[2]);
    else if (start) put(method, `${start[2]}*`);
  }

  // `/` avec une clé dans l'adresse est une variante de `GET /`, pas une route de plus.
  return out.filter(
    (r) =>
      r.method !== 'ANY' || !out.some((o) => o.method !== 'ANY' && normPath(o.path) === normPath(r.path)),
  );
}

export function findInterfaces(
  ix: Index,
  tree: SourceTree,
  allFiles: string[],
  sites: PointSite[] = [],
): InterfacePoint[] {
  return new InterfaceFinder(ix, tree, allFiles, sites).run();
}

interface CollectFromMethodInput {
  file: FileFacts;
  fn: Fn;
  t: TypeDecl;
  base: Annotation | undefined;
  feign: Annotation | undefined;
  spring: Annotation | undefined;
  nest: Annotation | undefined;
}

interface ReadAnnotationInput {
  file: FileFacts;
  a: Annotation;
  fn: Fn;
  feign: Annotation | undefined;
  base: Annotation | undefined;
  s: Site;
  payload: Partial<InterfacePoint>;
  spring: Annotation | undefined;
  nest: Annotation | undefined;
}

interface AddAnnotatedRoutesInput {
  a: Annotation;
  fn: Fn;
  file: FileFacts;
  feign: Annotation | undefined;
  base: Annotation | undefined;
  s: Site;
  verb: string;
  payload: Partial<InterfacePoint>;
  spring: Annotation | undefined;
}

interface AddAnnotatedRouteInput {
  feign: Annotation | undefined;
  retrofit: boolean;
  s: Site;
  pre: Resolved;
  p: Resolved;
  fn: Fn;
  verb: string;
  payload: Partial<InterfacePoint>;
  spring: Annotation | undefined;
  base: Annotation | undefined;
  file: FileFacts;
}

interface AddDeclaredClientInput {
  feign: Annotation | undefined;
  s: Site;
  pre: Resolved;
  p: Resolved;
  fn: Fn;
  verb: string;
  payload: Partial<InterfacePoint>;
}

interface AddSpringRouteInput {
  file: FileFacts;
  s: Site;
  fn: Fn;
  spring: Annotation | undefined;
  verb: string;
  pre: Resolved;
  p: Resolved;
  payload: Partial<InterfacePoint>;
}

interface AddNestRouteInput {
  a: Annotation;
  nest: Annotation;
  s: Site;
  fn: Fn;
  payload: Partial<InterfacePoint>;
}

interface CollectTypeScriptInput {
  file: FileFacts;
  local: (name: string) => Local;
  fn: Fn;
  type: TypeDecl | undefined;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  scopeOf: (c: Call) => Scope;
}

interface CollectTsCallInput {
  c: Call;
  web: boolean;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  scopeOf: (c: Call) => Scope;
  fn: Fn;
  isRouter: (recv: string | undefined) => boolean;
  file: FileFacts;
  instance: (recv: string | undefined) => { base?: Resolved } | undefined;
  type: TypeDecl | undefined;
  httpLib: boolean;
}

interface AddRouterCallInput {
  c: Call;
  web: boolean;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  scopeOf: (c: Call) => Scope;
  fn: Fn;
  a0: Arg;
  isRouter: (recv: string | undefined) => boolean;
  file: FileFacts;
  instance: (recv: string | undefined) => { base?: Resolved } | undefined;
  type: TypeDecl | undefined;
  httpLib: boolean;
}

interface CollectFetchInput {
  c: Call;
  a0: Arg;
  fn: Fn;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  a1: Arg;
}

interface AddClientCallInput {
  instance: (recv: string | undefined) => { base?: Resolved } | undefined;
  c: Call;
  type: TypeDecl | undefined;
  httpLib: boolean;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  a0: Arg;
}

interface AddFastifyRoutesInput {
  c: Call;
  a0: Arg;
  isRouter: (recv: string | undefined) => boolean;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  scopeOf: (c: Call) => Scope;
}

interface CollectRustCallInput {
  c: Call;
  web: boolean;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  file: FileFacts;
  scopeOf: (c: Call) => Scope;
  fn: Fn;
  reqw: boolean;
}

interface CollectTsMessagesInput {
  file: FileFacts;
  c: Call;
  a0: Arg;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  type: TypeDecl | undefined;
}

interface CollectJavaMessagesInput {
  type: TypeDecl | undefined;
  recv: string;
  fn: Fn;
  c: Call;
  a0: Arg;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  file: FileFacts;
  stream: boolean;
  a1: Arg;
}

interface AddJavaClientInput {
  REST: Record<string, string>;
  c: Call;
  a0: Arg;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  a1: Arg;
  recv: string;
  baseCall: Resolved;
  file: FileFacts;
  fn: Fn;
}

interface AddAxumRoutesInput {
  res: string | undefined;
  a0: Arg;
  a1: Arg;
  scoped: string | undefined;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  file: FileFacts;
  c: Call;
  scopeOf: (c: Call) => Scope;
}

interface AddAxumRouteInput {
  m: RegExpExecArray;
  file: FileFacts;
  c: Call;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  scopeOf: (c: Call) => Scope;
  path: string;
}

interface AddMountInput {
  isReg: boolean;
  a1: Arg;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  c: Call;
  a0: Arg;
  file: FileFacts;
  scopeOf: (c: Call) => Scope;
}

interface AddRustMountsInput {
  t: Arg;
  fn: Fn;
  file: FileFacts;
  scopeOf: (c: Call) => Scope;
  c: Call;
  prefix: string;
}

interface CollectRustClientsInput {
  reqw: boolean;
  c: Call;
  a0: Arg;
  recv: string;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  a1: Arg;
  file: FileFacts;
}

interface AddRouteInput {
  file: FileFacts;
  c: Call;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  scopeOf: (c: Call) => Scope;
  p: string;
}

interface AddChainedRouteInput {
  c: Call;
  s: { file: FileFacts; fn: Fn; type?: TypeDecl };
  scopeOf: (c: Call) => Scope;
  fn: Fn;
  chain: RegExpExecArray;
}

class InterfaceFinder {
  private readonly sites: PointSite[];
  private readonly ix: Index;
  private readonly tree: SourceTree;
  private readonly allFiles: string[];
  private now: Pick<PointSite, 'call' | 'target' | 'range'> = {};
  private readonly out = new Map<string, InterfacePoint>();
  // ---- Annotations et décorateurs (Spring, JAX-RS, Feign, NestJS, attributs Rust)
  private readonly HTTP_ANNO = HTTP_MAPPING_ANNOTATION;
  // ---- Routes et clients impératifs
  private readonly mounts: Mount[] = [];
  private readonly routes: {
    call?: Call;
    target?: PointSite['target'];
    s: Site;
    line: number;
    scope: Scope;
    tech: string;
    method: string;
    path: string;
    handler?: string;
    payload: Partial<InterfacePoint>;
  }[] = [];
  private readonly bindings: { queue: string; exchange: string; key: string }[] = [];
  // ---- gRPC
  private readonly protos = new Map<
    string,
    { file: string; line: number; pkg: string; project: string; rpcs: Record<string, string> }
  >();

  constructor(ix: Index, tree: SourceTree, allFiles: string[], sites: PointSite[] = []) {
    this.sites = sites;
    this.ix = ix;
    this.tree = tree;
    this.allFiles = allFiles;
  }

  run(): InterfacePoint[] {
    this.collectAnnotated();

    this.collectUnits();
    this.resolveRoutes();
    this.now = {};

    this.readProtos();
    this.collectGrpc();
    this.unwrapClients();
    this.linkQueues();

    return [...this.out.values()].sort((a, b) => a.key.localeCompare(b.key));
  }

  private collectAnnotated(): void {
    for (const t of this.ix.types) {
      this.collectFromType(t);
    }
  }

  private collectFromType(t: TypeDecl): void {
    const file = this.ix.byPath.get(t.file)!;
    const an = (n: RegExp) => t.annotations.find((a) => n.test(a.name));
    const feign = an(HTTP_CLIENT_ANNOTATION);
    const nest = file.lang === 'typescript' ? an(NEST_CONTROLLER) : undefined;
    const spring = file.lang === 'java' ? an(SPRING_CONTROLLER) : undefined;
    const base = an(BASE_PATH_ANNOTATION);

    for (const fn of t.methods) {
      this.collectFromMethod({ file, fn, t, base, feign, spring, nest });
    }

    for (const fd of t.fields)
      for (const a of fd.annotations)
        if (a.name === 'Channel')
          this.smallrye(
            { file, fn: file.top, type: t },
            fd.line,
            'outgoing',
            this.str(a.props.value, { file, fn: file.top }).value,
          );
  }

  private collectFromMethod({ file, fn, t, base, feign, spring, nest }: CollectFromMethodInput): void {
    const s: Site = { file, fn, type: t };

    const payload = this.contract(
      s,
      (
        fn.params.find((p) => p.annotations.some((a) => BODY_ANNOTATION.test(a.name))) ??
        (base?.name === 'Path' ? fn.params.find((p) => !p.annotations.length) : undefined)
      )?.type,
      fn.ret,
    );

    for (const a of fn.annotations) {
      this.readAnnotation({ file, a, fn, feign, base, s, payload, spring, nest });
    }
  }

  private readAnnotation({ file, a, fn, feign, base, s, payload, spring, nest }: ReadAnnotationInput): void {
    // --- HTTP
    if (file.lang === 'java') {
      const verb =
        this.HTTP_ANNO.exec(a.name)?.[1] ??
        (a.name === 'RequestMapping'
          ? (REQUEST_METHOD.exec(a.text)?.[1] ?? 'ANY')
          : JAXRS_METHOD.test(a.name)
            ? a.name
            : undefined);

      if (verb) {
        this.addAnnotatedRoutes({ a, fn, file, feign, base, s, verb, payload, spring });
      }
    } else if (file.lang === 'typescript' && nest) {
      this.addNestRoute({ a, nest, s, fn, payload });
    }

    this.readMessageAnnotation(a, s, fn, file);
  }

  private addAnnotatedRoutes({
    a,
    fn,
    file,
    feign,
    base,
    s,
    verb,
    payload,
    spring,
  }: AddAnnotatedRoutesInput): void {
    const own = a.props.value ?? a.props.path ?? a.props.url;
    const sub = fn.annotations.find((x) => x.name === 'Path')?.props.value;
    const retrofit = this.imports(file, RETROFIT_PACKAGE);

    const prefixArg = feign
      ? (feign.props.path ?? feign.props.url ?? base?.props.value)
      : (base?.props.value ?? base?.props.path);

    for (const pre of prefixArg
      ? this.many(prefixArg, s)
      : [{ value: '', hints: [], complete: true } as Resolved])
      for (const p of own || sub
        ? this.many(own ?? sub, s)
        : [{ value: '', hints: [], complete: true } as Resolved]) {
        this.addAnnotatedRoute({ feign, retrofit, s, pre, p, fn, verb, payload, spring, base, file });
      }
  }

  private addAnnotatedRoute({
    feign,
    retrofit,
    s,
    pre,
    p,
    fn,
    verb,
    payload,
    spring,
    base,
    file,
  }: AddAnnotatedRouteInput): void {
    if (feign || retrofit) {
      this.addDeclaredClient({ feign, s, pre, p, fn, verb, payload });
    } else if (spring || base) {
      this.addSpringRoute({ file, s, fn, spring, verb, pre, p, payload });
    }
  }

  private addDeclaredClient({ feign, s, pre, p, fn, verb, payload }: AddDeclaredClientInput): void {
    const name = this.str(feign?.props.name ?? feign?.props.value ?? feign?.props.configKey, s);

    const u = parseUrl({
      value: `${pre.value.replace(TRAILING_SLASH, '')}/${p.value.replace(LEADING_SLASH, '')}`,
      hints: [...pre.hints, ...p.hints],
      complete: true,
    });

    if (u)
      this.http(
        s,
        fn.line,
        'client',
        feign ? (feign.name === 'FeignClient' ? 'Feign' : 'client déclaratif') : 'Retrofit',
        verb,
        u.path,
        {
          host: u.host ?? (feign?.name === 'FeignClient' ? name.value : undefined),
          hints: [...u.hints, ...name.hints],
          ...payload,
        },
      );
  }

  private addSpringRoute({ file, s, fn, spring, verb, pre, p, payload }: AddSpringRouteInput): void {
    const ctx =
      this.ix.projects.find((x) => x.id === file.project)!.config['server.servlet.context-path'] ?? '';

    this.http(
      s,
      fn.line,
      'server',
      spring ? 'Spring' : 'JAX-RS',
      verb,
      joinPath(ctx, pre.value, p.value),
      payload,
    );
  }

  private readMessageAnnotation(a: Annotation, s: Site, fn: Fn, file: FileFacts): void {
    // --- Messages
    const props = a.props;

    const sub = (tech: string, arg: Arg | undefined) =>
      this.many(arg, s).forEach((c) =>
        this.msg(s, fn.line, 'subscribe', tech, c, this.contract(s, fn.params[0]?.type, undefined)),
      );

    if (file.lang === 'java') {
      if (a.name === 'KafkaListener') sub('kafka', props.topics ?? props.topicPattern);
      if (a.name === 'RabbitListener') sub('rabbitmq', props.queues ?? props.queuesToDeclare);
      if (a.name === 'JmsListener') sub('jms', props.destination);
      if (a.name === 'SqsListener') sub('sqs', props.value ?? props.queueNames);
      if (a.name === 'PulsarListener') sub('pulsar', props.topics);
      if (REACTIVE_CHANNEL_ANNOTATION.test(a.name))
        this.smallrye(
          s,
          fn.line,
          a.name === 'Incoming' ? 'incoming' : 'outgoing',
          this.str(props.value, s).value,
        );
    } else if (file.lang === 'typescript' && NEST_MESSAGE_PATTERN.test(a.name))
      sub(this.nestTransport(file), a.args[0]);
  }

  private addNestRoute({ a, nest, s, fn, payload }: AddNestRouteInput): void {
    const verb = NEST_ROUTE_DECORATOR.exec(a.name)?.[1];
    const prefix = nest.props.path ?? nest.args[0];

    if (verb)
      for (const p of this.many(a.args[0], s).length
        ? this.many(a.args[0], s)
        : [{ value: '', hints: [], complete: true }])
        this.http(
          s,
          fn.line,
          'server',
          'NestJS',
          verb === 'All' ? 'ANY' : verb,
          joinPath(prefix?.props ? '' : this.str(prefix, s).value, p.value),
          payload,
        );
  }

  private collectUnits(): void {
    for (const s of this.ix.units()) {
      this.collectFromUnit(s);
    }
  }

  private collectFromUnit(s: { file: FileFacts; fn: Fn; type?: TypeDecl }): void {
    this.now = {};
    const { file, fn, type } = s;

    const scopeOf = (c: Call): Scope => {
      const root = LEADING_IDENTIFIER.exec(c.recv ?? '')?.[0];
      const holder = Object.entries(fn.locals).find(([, l]) => c.start >= l.start && c.end <= l.end)?.[0];

      return {
        file: file.path,
        start: c.start,
        vars: [lastId(c.recv), root, holder, fn.name, fn.name === '<module>' ? '' : 'default'].filter(
          Boolean,
        ) as string[],
      };
    };

    const local = (name: string) => fn.locals[name] ?? file.top.locals[name];

    if (file.lang === 'typescript') {
      this.collectTypeScript({ file, local, fn, type, s, scopeOf });
    }

    if (
      file.lang === 'typescript'
        ? this.imports(file, NODE_HTTP_PACKAGE)
        : fn.name === 'shouldInterceptRequest'
    )
      for (const r of written(fn)) {
        this.now = { range: r.range };
        this.http(s, r.line, 'server', file.lang === 'java' ? 'WebView' : 'Node', r.method, r.path);
      }

    if (file.lang === 'java') {
      this.collectJava(fn, type, file, s);
    }

    if (file.lang === 'rust') {
      this.collectRust(file, fn, s, scopeOf);
    }
  }

  private collectJava(
    fn: Fn,
    type: TypeDecl | undefined,
    file: FileFacts,
    s: { file: FileFacts; fn: Fn; type?: TypeDecl },
  ): void {
    const REST: Record<string, string> = {
      __proto__: null as never,
      getForObject: 'GET',
      getForEntity: 'GET',
      postForObject: 'POST',
      postForEntity: 'POST',
      postForLocation: 'POST',
      patchForObject: 'PATCH',
    };

    const baseCall = [fn, ...(type?.methods ?? [])].flatMap((u) =>
      u.calls
        .filter((c) => c.name === 'baseUrl' && c.args.length)
        .map((c) => this.ix.str(c.args[0].str, file, u, type)),
    )[0];

    const stream = this.imports(file, KAFKA_STREAMS_PACKAGE);

    for (const c of fn.calls) {
      this.now = { call: c };
      const [a0, a1] = c.args;
      const recv = c.recv ?? '';

      this.addJavaClient({ REST, c, a0, s, a1, recv, baseCall, file, fn });

      this.collectJavaMessages({ type, recv, fn, c, a0, s, file, stream, a1 });
    }
  }

  private collectTypeScript({ file, local, fn, type, s, scopeOf }: CollectTypeScriptInput): void {
    const web = this.imports(file, WEB_PACKAGE);

    const httpLib = this.imports(file, HTTP_CLIENT_PACKAGE);

    const isRouter = (recv: string | undefined) => {
      const id = lastId(recv);
      const l = local(id)?.text;

      if (l && ROUTER_CREATION.test(l)) return true;
      const p = fn.params.find((x) => x.name === id)?.type;

      if (p && ROUTER_TYPE.test(p)) return true;

      return web && !l?.includes('axios') && ROUTER_NAME.test(id);
    };

    /** Instance axios et son baseURL éventuel. */
    const instance = (recv: string | undefined): { base?: Resolved } | undefined => {
      return this.findHttpInstance(recv, file, type, fn);
    };

    for (const c of fn.calls) {
      this.collectTsCall({ c, web, s, scopeOf, fn, isRouter, file, instance, type, httpLib });
    }
  }

  private collectTsCall({
    c,
    web,
    s,
    scopeOf,
    fn,
    isRouter,
    file,
    instance,
    type,
    httpLib,
  }: CollectTsCallInput): void {
    this.now = { call: c };
    const [a0, a1] = c.args;

    if (this.addRouterCall({ c, web, s, scopeOf, fn, a0, isRouter, file, instance, type, httpLib })) return;

    this.collectFetch({ c, a0, fn, s, a1 });

    if (!c.recv && HTTP_CLIENT_FUNCTION.test(c.name) && a0) {
      const o = a0.props ?? a1?.props;

      this.client(
        s,
        c.line,
        c.name,
        o?.method ? this.str(o.method, s).value : 'GET',
        this.str(a0.props ? a0.props.url : a0, s),
      );
    }

    this.addFastifyRoutes({ c, a0, isRouter, s, scopeOf });
    // Montages : app.use('/x', router) ; fastify.register(plugin, { prefix }) ; app.route('/x', sub)
    const isReg = c.name === 'register';

    if (ROUTER_MOUNT.test(c.name) && c.args.length && isRouter(c.recv)) {
      this.addMount({ isReg, a1, s, c, a0, file, scopeOf });
    }

    this.collectTsMessages({ file, c, a0, s, type });
  }

  private addRouterCall({
    c,
    web,
    s,
    scopeOf,
    fn,
    a0,
    isRouter,
    file,
    instance,
    type,
    httpLib,
  }: AddRouterCallInput): boolean {
    if (c.recv && (VERBS.test(c.name) || c.name === 'all')) {
      const chain = ROUTE_CALL.exec(c.recv);

      if (chain && web) {
        this.addChainedRoute({ c, s, scopeOf, fn, chain });

        return true;
      }

      if (a0?.str && c.args.length >= 2 && isRouter(c.recv)) {
        const p = this.str(a0, s).value;

        if (ROUTE_PATH.test(p)) {
          this.addRoute({ file, c, s, scopeOf, p });

          return true;
        }
      }

      if (a0?.str && !isRouter(c.recv)) {
        this.addClientCall({ instance, c, type, httpLib, s, a0 });
      }
    }

    return false;
  }

  private addRoute({ file, c, s, scopeOf, p }: AddRouteInput): void {
    const tech = this.imports(file, FASTIFY_PACKAGE)
      ? 'Fastify'
      : this.imports(file, HONO_PACKAGE)
        ? 'Hono'
        : this.imports(file, KOA_PACKAGE)
          ? 'Koa'
          : 'Express';

    const h = c.args[c.args.length - 1].text;

    // `router.post<Params, Res, Body>` ou gestionnaire typé : trop variable pour en déduire un contrat fiable.
    this.routes.push({
      call: c,
      s,
      line: c.line,
      scope: scopeOf(c),
      tech,
      method: c.name === 'all' ? 'any' : c.name,
      path: p,
      handler: HANDLER_REFERENCE.test(h) ? h : undefined,
      payload: {},
    });
  }

  private addChainedRoute({ c, s, scopeOf, fn, chain }: AddChainedRouteInput): void {
    this.routes.push({
      call: c,
      s,
      line: c.line,
      scope: { ...scopeOf(c), vars: [LEADING_WORD.exec(c.recv!)![0], fn.name] },
      tech: 'Express',
      method: c.name,
      path: chain[2],
      payload: {},
    });
  }

  private collectFetch({ c, a0, fn, s, a1 }: CollectFetchInput): void {
    // `const post = (to, body) => fetch(to, …)`, écrite dans la fonction : l'adresse est chez ceux qui l'appellent.
    const wrap =
      !c.recv && c.name === 'fetch' && a0
        ? Object.entries(fn.closures ?? {}).find(
            ([, w]) => w.params.includes(a0.text) && c.start >= w.start && c.end <= w.end,
          )
        : undefined;

    const users = wrap
      ? fn.calls.filter((x) => !x.recv && x.name === wrap[0] && x.args[wrap[1].params.indexOf(a0.text)])
      : [];

    for (const x of users) {
      this.now = { call: x };

      this.client(
        s,
        x.line,
        'fetch',
        this.verbOf(a1, s),
        this.str(x.args[wrap![1].params.indexOf(a0.text)], s),
      );
    }

    if (!c.recv && c.name === 'fetch' && a0 && !users.length)
      this.client(s, c.line, 'fetch', this.verbOf(a1, s), this.str(a0, s));
  }

  private addClientCall({ instance, c, type, httpLib, s, a0 }: AddClientCallInput): void {
    const inst = instance(c.recv);
    const id = lastId(c.recv);
    const ft = type?.fields.find((f) => f.name === id)?.type ?? '';

    if (inst || HTTP_CLIENT_TYPE.test(ft) || (httpLib && HTTP_CLIENT_NAME.test(id)))
      this.client(
        s,
        c.line,
        NEST_HTTP_SERVICE.test(ft)
          ? 'HttpService'
          : ANGULAR_HTTP_CLIENT.test(ft)
            ? 'HttpClient'
            : inst || AXIOS_NAME.test(id)
              ? 'axios'
              : id,
        c.name,
        this.str(a0, s),
        inst?.base,
      );
  }

  private addFastifyRoutes({ c, a0, isRouter, s, scopeOf }: AddFastifyRoutesInput): void {
    if (c.name === 'route' && a0?.props?.url && isRouter(c.recv))
      for (const m of a0.props.method?.items ?? [a0.props.method])
        this.routes.push({
          call: c,
          s,
          line: c.line,
          scope: scopeOf(c),
          tech: 'Fastify',
          method: this.str(m, s).value || 'any',
          path: this.str(a0.props.url, s).value,
          payload: {},
        });
  }

  private collectRust(
    file: FileFacts,
    fn: Fn,
    s: { file: FileFacts; fn: Fn; type?: TypeDecl },
    scopeOf: (c: Call) => Scope,
  ): void {
    const actix = this.imports(file, RUST_MACRO_WEB_PACKAGE);

    for (const a of fn.annotations)
      if (VERBS.test(a.name) && (actix || RUST_MACRO_WEB_PATH.test(a.text)) && a.args[0]?.str)
        this.routes.push({
          s,
          line: fn.line,
          scope: { file: file.path, start: -1, vars: [fn.name] },
          tech: this.imports(file, ROCKET_PACKAGE) ? 'Rocket' : 'actix-web',
          method: a.name,
          path: this.str(a.args[0], s).value,
          handler: fn.name,
          payload: this.rustContract(s, fn),
        });
    const web = this.imports(file, RUST_WEB_PACKAGE);

    // `reqwest::get(…)` s'écrit souvent en chemin complet, sans `use`.
    const reqw =
      this.imports(file, RUST_HTTP_CLIENT_PACKAGE) ||
      fn.calls.some((c) => RUST_HTTP_CLIENT_CALL.test(c.recv ?? ''));

    for (const c of fn.calls) {
      this.collectRustCall({ c, web, s, file, scopeOf, fn, reqw });
    }
  }

  private collectRustCall({ c, web, s, file, scopeOf, fn, reqw }: CollectRustCallInput): void {
    this.now = { call: c };
    const [a0, a1] = c.args;
    const recv = c.recv ?? '';
    const scoped = ACTIX_SCOPE.exec(recv)?.[1];
    const res = ACTIX_RESOURCE.exec(recv)?.[1];

    if (web && c.name === 'route' && (a1 || res !== undefined)) {
      this.addAxumRoutes({ res, a0, a1, scoped, s, file, c, scopeOf });
    }

    if (web && RUST_ROUTER_MOUNT.test(c.name) && a0) {
      const withPath = RUST_PREFIXED_MOUNT.test(c.name);
      const t = withPath ? a1 : a0;
      const prefix = withPath ? this.str(a0, s).value : (scoped ?? '');

      if (t) {
        this.addRustMounts({ t, fn, file, scopeOf, c, prefix });
      }
    }

    this.collectRustClients({ reqw, c, a0, recv, s, a1, file });
  }

  private findHttpInstance(
    recv: string | undefined,
    file: FileFacts,
    type: TypeDecl | undefined,
    fn: Fn,
  ): { base?: Resolved } | undefined {
    const id = lastId(recv);

    const inRange = (u: Fn, a: number, b: number) => {
      const c = u.calls.find(
        (x) => x.name === 'create' && AXIOS.test(x.recv ?? '') && x.start >= a && x.end <= b,
      );

      return (
        c && {
          base: c.args[0]?.props?.baseURL
            ? this.ix.str(c.args[0].props.baseURL.str, file, u, type)
            : undefined,
        }
      );
    };

    for (const u of [fn, file.top]) {
      const l = u.locals[id];
      const r = l && inRange(u, l.start, l.end);

      if (r) return r;
    }

    for (const m of type?.methods ?? []) {
      const as = m.assigns.find((a) => a.field === id);
      const r = as && inRange(m, as.start, as.end);

      if (r) return r;
    }

    const init = type?.fields.find((f) => f.name === id)?.init;

    if (AXIOS_CREATION.test(init ?? '')) {
      return this.fieldInstance(type, file);
    }

    return this.findSharedInstance(recv, id, file);
  }

  private fieldInstance(type: TypeDecl | undefined, file: FileFacts): { base?: Resolved } | undefined {
    const c = type!.methods
      .find((m) => m.name === '<init>')
      ?.calls.find((x) => AXIOS.test(x.recv ?? '') && x.name === 'create');

    return {
      base: c?.args[0]?.props?.baseURL
        ? this.ix.str(c.args[0].props.baseURL.str, file, undefined, type)
        : undefined,
    };
  }

  private findSharedInstance(
    recv: string | undefined,
    id: string,
    file: FileFacts,
  ): { base?: Resolved } | undefined {
    // Client partagé : `import { ordersApi } from './clients'`.
    const imp = recv === id ? file.imports.find((i) => i.local === id) : undefined;
    const target = imp && this.ix.resolveTsImport(imp.source, file.path)?.file;

    const l =
      target?.top.locals[
        imp!.name === 'default'
          ? (target.reexports.find((r) => r.local === 'default')?.name ?? '')
          : imp!.name
      ];

    if (l) {
      const c = target!.top.calls.find(
        (x) => x.name === 'create' && AXIOS.test(x.recv ?? '') && x.start >= l.start && x.end <= l.end,
      );

      if (c)
        return {
          base: c.args[0]?.props?.baseURL
            ? this.ix.str(c.args[0].props.baseURL.str, target!, target!.top)
            : undefined,
        };
    }

    return undefined;
  }

  private collectTsMessages({ file, c, a0, s, type }: CollectTsMessagesInput): void {
    // --- Messagerie
    const kafka = this.imports(file, KAFKA_PACKAGE) || KAFKA_CLIENT_NAME.test(c.recv ?? '');

    if (c.name === 'send' && kafka && a0?.props?.topic)
      this.msg(s, c.line, 'publish', 'kafka', this.str(a0.props.topic, s));
    if (c.name === 'sendBatch' && a0?.props?.topicMessages)
      for (const it of a0.props.topicMessages.items ?? [])
        if (it.props?.topic) this.msg(s, c.line, 'publish', 'kafka', this.str(it.props.topic, s));
    if (c.name === 'subscribe' && kafka && a0?.props)
      [...this.many(a0.props.topic, s), ...this.many(a0.props.topics, s)].forEach((t) =>
        this.msg(s, c.line, 'subscribe', 'kafka', t),
      );
    const field = type?.fields.find((f) => f.name === lastId(c.recv));

    if (NEST_CLIENT_METHOD.test(c.name) && a0?.str && field && NEST_CLIENT_TYPE.test(field.type))
      this.msg(s, c.line, 'publish', this.nestTransport(file), this.str(a0, s));
    if (this.imports(file, AMQP_PACKAGE)) this.amqp(s, c);
    if (this.imports(file, NATS_PACKAGE) && NATS_METHOD.test(c.name) && a0?.str)
      this.msg(s, c.line, c.name === 'subscribe' ? 'subscribe' : 'publish', 'nats', this.str(a0, s));
    if (this.imports(file, REDIS_PACKAGE) && REDIS_PUBSUB_METHOD.test(c.name) && a0?.str)
      this.msg(s, c.line, PUBLISH_METHOD.test(c.name) ? 'publish' : 'subscribe', 'redis', this.str(a0, s));
    if (this.imports(file, MQTT_PACKAGE) && PUBSUB_METHOD.test(c.name) && a0?.str)
      this.msg(s, c.line, c.name as 'publish' | 'subscribe', 'mqtt', this.str(a0, s));
    if (c.isNew && this.imports(file, BULL_PACKAGE) && BULL_CLASS.test(c.name) && a0?.str)
      this.msg(s, c.line, c.name === 'Queue' ? 'publish' : 'subscribe', 'bullmq', this.str(a0, s));
    if (c.isNew && SQS_COMMAND.test(c.name) && a0?.props?.QueueUrl)
      this.msg(s, c.line, c.name[0] === 'S' ? 'publish' : 'subscribe', 'sqs', this.str(a0.props.QueueUrl, s));
    if (c.isNew && c.name === 'PublishCommand' && a0?.props?.TopicArn)
      this.msg(s, c.line, 'publish', 'sns', this.str(a0.props.TopicArn, s));
  }

  private collectJavaMessages({
    type,
    recv,
    fn,
    c,
    a0,
    s,
    file,
    stream,
    a1,
  }: CollectJavaMessagesInput): void {
    const rt =
      type?.fields.find((f) => f.name === lastId(recv))?.type ??
      fn.params.find((p) => p.name === lastId(recv))?.type ??
      '';

    if (c.name === 'send' && KAFKA_TEMPLATE_TYPE.test(rt || recv.replace(LEADING_K, 'K')) && a0?.str)
      this.msg(
        s,
        c.line,
        'publish',
        'kafka',
        this.str(a0, s),
        this.contract(s, this.payloadType(s, c.args[c.args.length - 1]), undefined),
      );
    if (c.isNew && c.name === 'ProducerRecord' && a0?.str)
      this.msg(s, c.line, 'publish', 'kafka', this.str(a0, s));
    if (c.name === 'subscribe' && this.imports(file, KAFKA_CLIENTS_PACKAGE) && a0)
      this.many(a0, s).forEach((t) => this.msg(s, c.line, 'subscribe', 'kafka', t));
    if (stream && c.name === 'stream' && a0?.str) this.msg(s, c.line, 'subscribe', 'kafka', this.str(a0, s));
    if (stream && c.name === 'to' && a0?.str) this.msg(s, c.line, 'publish', 'kafka', this.str(a0, s));

    if (TEMPLATE_SEND_METHOD.test(c.name) && RABBIT_TYPE.test(rt || recv) && a0?.str) {
      if (c.args.length >= EXCHANGE_KEY_AND_MESSAGE)
        this.msg(s, c.line, 'publish', 'rabbitmq', this.str(a1, s), { exchange: this.str(a0, s).value });
      else this.msg(s, c.line, 'publish', 'rabbitmq', this.str(a0, s));
    }

    if (c.name === 'convertAndSend' && JMS_TYPE.test(rt || recv))
      this.msg(s, c.line, 'publish', 'jms', this.str(a0, s));
    if (SEND_PREFIX.test(c.name) && SQS_TEMPLATE_TYPE.test(rt) && a0?.str)
      this.msg(s, c.line, 'publish', 'sqs', this.str(a0, s));
  }

  private addJavaClient({ REST, c, a0, s, a1, recv, baseCall, file, fn }: AddJavaClientInput): void {
    if (REST[c.name] && a0) this.client(s, c.line, 'RestTemplate', REST[c.name], this.str(a0, s));
    else if (c.name === 'exchange' && a1 && HTTP_METHOD_CONSTANT.test(a1.text))
      this.client(s, c.line, 'RestTemplate', a1.text.split('.').pop()!, this.str(a0, s));
    else if (REST_TEMPLATE_VOID_METHOD.test(c.name) && REST_CLIENT_NAME.test(recv) && a0?.str)
      this.client(s, c.line, 'RestTemplate', c.name, this.str(a0, s));
    else if (c.name === 'uri' && a0?.str && WEB_CLIENT_CHAIN.test(recv)) {
      const v = WEB_CLIENT_METHOD.exec(recv)?.[1] ?? WEB_CLIENT_METHOD_CONSTANT.exec(recv)![1];

      this.client(s, c.line, 'WebClient', v, this.str(a0, s), baseCall);
    } else if (
      c.name === 'create' &&
      recv === 'URI' &&
      this.imports(file, JAVA_NET_PACKAGE) &&
      fn.calls.some((x) => x.name === 'newBuilder' && JAVA_HTTP_REQUEST.test(x.recv ?? ''))
    ) {
      const v = fn.calls.find((x) => JAVA_REQUEST_METHOD.test(x.name));

      this.client(
        s,
        c.line,
        'java.net.http',
        v?.name === 'method' ? this.str(v.args[0], s).value : (v?.name ?? 'GET'),
        this.str(a0, s),
      );
    } else if (c.name === 'url' && this.imports(file, OKHTTP_PACKAGE) && a0?.str) {
      const v = fn.calls.find(
        (x) => LOWERCASE_HTTP_METHOD.test(x.name) && REQUEST_BUILDER.test(x.recv ?? ''),
      );

      this.client(s, c.line, 'OkHttp', v?.name ?? 'GET', this.str(a0, s));
    }
  }

  private addAxumRoutes({ res, a0, a1, scoped, s, file, c, scopeOf }: AddAxumRoutesInput): void {
    const text = (res !== undefined ? a0 : a1)?.text ?? '';
    const path = res ?? joinPath(scoped ?? '', this.str(a0, s).value);

    for (const m of text.matchAll(AXUM_METHOD_HANDLER)) {
      this.addAxumRoute({ m, file, c, s, scopeOf, path });
    }
  }

  private addAxumRoute({ m, file, c, s, scopeOf, path }: AddAxumRouteInput): void {
    const name = m[2].split('::').pop()!;

    // `web::me` : le module départage les fonctions homonymes ; `use web::me` aussi.
    const mod =
      m[2].split('::').at(-2) ??
      file.imports
        .find((i) => i.local === name)
        ?.source.split('::')
        .pop();

    const same = this.ix.files.filter(
      (f) => f.lang === 'rust' && f.project === file.project && f.functions.some((x) => x.name === name),
    );

    const hf =
      m[2] === name && same.includes(file)
        ? file
        : (same.find((f) => f.module.split('::').pop() === mod) ?? same[0]);

    const h = hf?.functions.find((f) => f.name === name);

    this.routes.push({
      call: c,
      target: h && hf ? { file: hf, fn: h } : undefined,
      s,
      line: c.line,
      scope: scopeOf(c),
      tech: this.imports(file, ACTIX_PACKAGE) ? 'actix-web' : 'axum',
      method: m[1],
      path,
      handler: name || undefined,
      payload: h && hf ? this.rustContract({ file: hf, fn: h }, h) : {},
    });
  }

  private addMount({ isReg, a1, s, c, a0, file, scopeOf }: AddMountInput): void {
    const prefix = isReg
      ? this.str(a1?.props?.prefix, s).value
      : c.args.length > 1 && a0.str && LEADING_SLASH.test(this.str(a0, s).value)
        ? this.str(a0, s).value
        : '';

    const t = isReg ? a0 : c.args[c.args.length - 1];
    const name = LEADING_REFERENCE.exec(t.text)?.[1];

    if (name) {
      const imp = file.imports.find((i) => i.local === name);
      const tf = imp && this.ix.resolveTsImport(imp.source, file.path)?.file;

      const names = imp
        ? [
            imp.name === '*' ? lastId(t.text) : imp.name,
            ...(imp.name === 'default' && tf
              ? tf.reexports.filter((r) => r.local === 'default').map((r) => r.name)
              : []),
          ]
        : [name];

      if (tf || !imp)
        this.mounts.push({
          ...scopeOf(c),
          prefix,
          target: {
            file: tf?.path ?? file.path,
            names,
            range: INLINE_FUNCTION.test(t.text) ? [t.start, t.end] : undefined,
          },
        });
    }
  }

  private addRustMounts({ t, fn, file, scopeOf, c, prefix }: AddRustMountsInput): void {
    const names = t.text.match(WORDS)?.filter((x) => !RUST_ROUTER_WORD.test(x) || x === lastId(t.text)) ?? [];

    const l = fn.locals[t.text];

    const files = new Set([
      file.path,
      ...this.ix.files
        .filter((f) => f.project === file.project && f.functions.some((x) => names.includes(x.name)))
        .map((f) => f.path),
    ]);

    for (const tf of files) {
      // `orders::router()` : le segment de module départage les fonctions homonymes.
      const mod = MODULE_FUNCTION.exec(t.text)?.[1];
      const m = this.ix.byPath.get(tf)!.module;

      if (tf !== file.path && mod && mod !== 'crate' && !m.split('::').includes(mod)) continue;

      this.mounts.push({
        ...scopeOf(c),
        prefix,
        target: {
          file: tf,
          names: tf === file.path && mod && mod !== 'crate' && mod !== 'Self' ? [] : names,
          range: tf === file.path ? (l ? [l.start - 1, l.end] : [t.start - 1, t.end]) : undefined,
        },
      });
    }
  }

  private collectRustClients({ reqw, c, a0, recv, s, a1, file }: CollectRustClientsInput): void {
    if (reqw && VERBS.test(c.name) && a0?.str && RUST_HTTP_CLIENT_NAME.test(recv)) {
      const u = this.str(a0, s);

      if (SLASH_OR_BRACE.test(u.value))
        this.client(s, c.line, UREQ_CRATE.test(recv) ? 'ureq' : 'reqwest', c.name, u);
    }

    if (reqw && c.name === 'request' && a1?.str && RUST_METHOD_CONSTANT.test(a0.text))
      this.client(s, c.line, 'reqwest', a0.text.split('::').pop()!, this.str(a1, s));
    if (c.name === 'to' && RDKAFKA_RECORD.test(recv))
      this.msg(s, c.line, 'publish', 'kafka', this.str(a0, s));
    if (c.name === 'subscribe' && this.imports(file, RDKAFKA_CRATE) && a0)
      this.many(a0, s).forEach((t) => this.msg(s, c.line, 'subscribe', 'kafka', t));
    if (this.imports(file, LAPIN_CRATE)) this.amqp(s, c);
    if (this.imports(file, NATS_CRATE) && RUST_NATS_METHOD.test(c.name) && a0?.str)
      this.msg(s, c.line, SUBSCRIBE_METHOD.test(c.name) ? 'subscribe' : 'publish', 'nats', this.str(a0, s));
    if (this.imports(file, REDIS_CRATE) && PUBSUB_METHOD.test(c.name) && a0?.str)
      this.msg(s, c.line, c.name as 'publish' | 'subscribe', 'redis', this.str(a0, s));
  }

  private resolveRoutes(): void {
    for (const r of this.routes)
      for (const pre of ((this.now = { call: r.call, target: r.target }), prefixes(this.mounts, r.scope)))
        this.http(r.s, r.line, 'server', r.tech, r.method, joinPath(pre, r.path), {
          ...r.payload,
          ...(r.handler ? { handler: r.handler } : {}),
        });
  }

  private readProtos(): void {
    for (const [file, src] of this.tree.readAll(this.allFiles.filter((f) => f.endsWith('.proto')))) {
      const clean = src.replace(LINE_COMMENT, '').replace(BLOCK_COMMENT, (m) => m.replace(NOT_NEW_LINE, ''));
      const pkg = PROTO_PACKAGE.exec(clean)?.[1] ?? '';

      for (const m of clean.matchAll(PROTO_SERVICE)) {
        let depth = 1;
        let i = m.index + m[0].length;
        const start = i;

        for (; i < clean.length && depth; i++) depth += clean[i] === '{' ? 1 : clean[i] === '}' ? -1 : 0;
        const rpcs: Record<string, string> = {};

        for (const r of clean.slice(start, i).matchAll(PROTO_RPC))
          rpcs[`rpc.${r[1]}`] = `${r[2].trim()} → ${r[3].trim()}`;

        this.protos.set(m[1], {
          file,
          line: clean.slice(0, m.index).split('\n').length,
          pkg,
          project: projectOf(this.ix.projects, file).id,
          rpcs,
        });
      }
    }
  }

  private collectGrpc(): void {
    if (this.protos.size) {
      const rpc = (s: Site, line: number, role: 'server' | 'client', tech: string, name: string) => {
        const p = this.protos.get(name);

        if (p)
          this.add(s, line, {
            kind: 'grpc',
            role,
            tech,
            label: p.pkg ? `${p.pkg}.${name}` : name,
            shape: role === 'server' ? p.rpcs : {},
          });
      };

      for (const t of this.ix.types) {
        this.collectGrpcType(t, rpc);
      }

      for (const s of this.ix.units())
        for (const c of s.fn.calls) {
          this.now = { call: c };

          const stub = GRPC_STUB_FACTORY.test(c.name) && GRPC_CLASS.exec(c.recv ?? '')?.[1];

          if (stub) rpc(s, c.line, 'client', 'grpc-java', stub);

          const cl = c.isNew
            ? GRPC_NODE_CLIENT.exec(c.name)?.[1]
            : s.file.lang === 'rust' && RUST_CLIENT_CONSTRUCTOR.test(c.name)
              ? GRPC_RUST_CLIENT.exec(c.recv ?? '')?.[1]
              : undefined;

          if (cl) rpc(s, c.line, 'client', s.file.lang === 'rust' ? 'tonic' : 'grpc-js', cl);
          if (c.name === 'addService')
            rpc(
              s,
              c.line,
              'server',
              'grpc-js',
              NEST_GRPC_SERVICE.exec(c.args[0]?.text ?? '')?.[0].replace(SERVICE_SUFFIX, '') ?? '',
            );
          if (c.name === 'getService' && c.args[0]?.str)
            rpc(s, c.line, 'client', 'NestJS gRPC', this.str(c.args[0], s).value);
        }
    }
  }

  private collectGrpcType(
    t: TypeDecl,
    rpc: (s: Site, line: number, role: 'server' | 'client', tech: string, name: string) => void,
  ): void {
    const file = this.ix.byPath.get(t.file)!;
    const s: Site = { file, fn: file.top, type: t };

    for (const e of t.extends) {
      const n = GRPC_BASE_CLASS.exec(head(e))?.[1];

      if (n)
        this.add(s, t.line, {
          kind: 'grpc',
          role: 'server',
          tech: 'grpc-java',
          handler: t.name,
          label: this.protos.get(n)?.pkg ? `${this.protos.get(n)!.pkg}.${n}` : n,
          shape: this.protos.get(n)?.rpcs ?? {},
        });
    }

    if (t.lang === 'rust')
      for (const i of t.implements)
        if (this.protos.has(head(i)))
          this.add(s, t.line, {
            kind: 'grpc',
            role: 'server',
            tech: 'tonic',
            handler: t.name,
            label: [this.protos.get(head(i))!.pkg, head(i)].filter(Boolean).join('.'),
            shape: this.protos.get(head(i))!.rpcs,
          });
    for (const m of t.methods)
      for (const a of m.annotations)
        if (a.name === 'GrpcMethod')
          rpc({ file, fn: m, type: t }, m.line, 'server', 'NestJS gRPC', this.str(a.args[0], s).value);
  }

  /** Un client HTTP maison (`get(path) { return this.http.get(join(base, path)) }`) : la requête est chez ses appelants. */
  private unwrapClients(): void {
    // Un client HTTP maison (`get(path) { return this.http.get(join(base, path)) }`) : l'adresse est chez ceux qui l'appellent.
    const rs = new Resolver(this.ix);

    const seen = new Set<Fn>();

    for (let turn = 0; turn < MAX_PROPAGATION_TURNS; turn++) {
      const wraps = new Map<Fn, { index: number; tech: string; method: string; open: boolean }>();

      this.findWrappers(seen, wraps);

      if (!wraps.size) break;
      const names = new Set([...wraps.keys()].map((f) => f.name));
      const used = new Set<Fn>();

      this.resolveWrapped(names, rs, wraps, used);

      for (const f of wraps.keys()) seen.add(f);
      for (let i = this.sites.length - 1; i >= 0; i--)
        if (used.has(this.sites[i].fn) && this.out.get(this.sites[i].key)?.role === 'client')
          this.sites.splice(i, 1);
      const kept = new Map(this.sites.map((x) => [x.key, x]));

      for (const [k, p] of this.out)
        if (p.kind === 'http' && p.role === 'client') {
          const x = kept.get(k);

          if (!x) this.out.delete(k);
          else if (
            x.call &&
            !this.sites.some((y) => y.key === k && y.file.path === p.loc.file && y.call?.line === p.loc.line)
          ) {
            p.loc = { file: x.file.path, line: x.call.line };
            p.handler = x.type ? `${x.type.name}.${x.fn.name}` : x.fn.name;
          }
        }
    }
  }

  private resolveWrapped(
    names: Set<string>,
    rs: Resolver,
    wraps: Map<Fn, { index: number; tech: string; method: string; open: boolean }>,
    used: Set<Fn>,
  ): void {
    for (const s of this.ix.units())
      if (s.file.lang === 'typescript')
        for (const c of s.fn.calls) {
          const target = names.has(c.name)
            ? rs.call(c, { file: s.file, fn: s.fn, owner: s.type, self: s.type })?.fn
            : undefined;

          const w = target && wraps.get(target);

          if (!w || target === s.fn || !c.args[w.index]) continue;
          this.now = { call: c };
          const verb = w.open && c.args.map((q) => q.props?.method).find((q) => q);
          const url = this.str(c.args[w.index], s);

          // Un appel qui ne fait que transmettre l'adresse sera remonté au tour suivant.
          this.client(
            s,
            c.line,
            w.tech,
            verb ? this.str(verb, s).value : w.method,
            url.value ? url : { value: '{url}', hints: [], complete: false },
          );

          used.add(target!);
        }
  }

  private findWrappers(
    seen: Set<Fn>,
    wraps: Map<Fn, { index: number; tech: string; method: string; open: boolean }>,
  ): void {
    for (const x of this.sites) {
      const p = this.out.get(x.key);
      const c = x.call;
      const a = c?.args[0];

      if (
        !p ||
        !c ||
        !a ||
        p.kind !== 'http' ||
        p.role !== 'client' ||
        x.file.lang !== 'typescript' ||
        seen.has(x.fn) ||
        !ONLY_ROOT_OR_PLACEHOLDERS.test(p.path!)
      )
        continue;
      const text = a.props ? (a.props.url?.text ?? '') : a.text;

      const index = x.fn.params.findIndex(
        (q) =>
          new RegExp(`(?<![\\w$.])${q.name.replace(NON_WORD, '')}(?![\\w$])`).test(text) &&
          URL_PARAMETER_NAME.test(q.name) &&
          STRING_OR_UNTYPED.test(q.type),
      );

      if (index >= 0) wraps.set(x.fn, { index, tech: p.tech, method: p.method!, open: c.name === 'fetch' });
    }
  }

  private linkQueues(): void {
    // Une file liée à un exchange reçoit les messages publiés sur cet exchange : on l'écrit sur l'abonnement.
    for (const p of this.out.values())
      if (p.role === 'subscribe' && p.tech === 'rabbitmq')
        p.exchange =
          this.bindings
            .filter((b) => b.queue === p.channel)
            .map((b) => `${b.exchange}|${b.key}`)
            .join('\n') || undefined;
  }

  private add(
    s: Site,
    line: number,
    p: Pick<InterfacePoint, 'kind' | 'role' | 'tech' | 'label'> & Partial<InterfacePoint>,
  ): void {
    const key = `${s.file.project}|${p.kind}|${p.role}|${p.label}`;

    this.sites.push({ key, file: s.file, fn: s.fn, type: s.type, ...this.now });
    const old = this.out.get(key);

    if (old) {
      old.hints = [...new Set([...old.hints, ...(p.hints ?? [])])];

      return;
    }

    const handler =
      p.handler ??
      (s.type ? `${s.type.name}.${s.fn.name}` : s.fn.name === '<module>' ? s.file.path : s.fn.name);

    this.out.set(key, {
      hints: [],
      resolved: true,
      shape: {},
      ...p,
      key,
      project: s.file.project,
      handler,
      loc: { file: s.file.path, line },
    });
  }

  private str(a: Arg | Str | undefined, s: Site): Resolved {
    return this.ix.str(Array.isArray(a) ? a : a?.str, s.file, s.fn, s.type);
  }

  private many(a: Arg | undefined, s: Site): Resolved[] {
    return a?.items ? a.items.map((i) => this.str(i, s)) : a ? [this.str(a, s)] : [];
  }

  private imports(f: FileFacts, re: RegExp): boolean {
    return f.imports.some((i) => re.test(i.source));
  }

  private http(
    s: Site,
    line: number,
    role: 'server' | 'client',
    tech: string,
    method: string,
    path: string,
    extra: Partial<InterfacePoint> = {},
  ): void {
    const p = normPath(path);
    const m = method.toUpperCase();

    this.add(s, line, {
      kind: 'http',
      role,
      tech,
      method: m,
      path: p,
      label: `${m} ${p}`,
      resolved: !ONLY_PLACEHOLDERS.test(p) || role === 'server',
      ...extra,
    });
  }

  private client(s: Site, line: number, tech: string, method: string, url: Resolved, base?: Resolved): void {
    const full: Resolved =
      base && !ABSOLUTE_URL.test(url.value)
        ? {
            value: base.value.replace(TRAILING_SLASH, '') + '/' + url.value.replace(LEADING_SLASH, ''),
            hints: [...base.hints, ...url.hints],
            complete: true,
          }
        : url;

    const u = parseUrl(full);

    if (u) this.http(s, line, 'client', tech, method, u.path, { host: u.host, hints: u.hints });
  }

  /** Méthode donnée à `fetch`. Choisie par une condition : on ne tranche pas. */
  private verbOf(o: Arg | undefined, s: Site): string {
    return o?.props?.method
      ? this.str(o.props.method, s).value
      : o && !o.props && METHOD_OPTION.test(o.text)
        ? 'ANY'
        : 'GET';
  }

  private contract(s: Site, req: string | undefined, res: string | undefined): Partial<InterfacePoint> {
    const from = s.type ?? s.file;

    return {
      request: req,
      response: res,
      shape: { ...shapeOf(this.ix, req, from, 'requête'), ...shapeOf(this.ix, res, from, 'réponse') },
    };
  }

  private msg(
    s: Site,
    line: number,
    role: 'publish' | 'subscribe',
    tech: string,
    ch: Resolved,
    extra: Partial<InterfacePoint> = {},
  ): void {
    const value = ch.value.replace(QUEUE_URL, '').replace(ARN_PREFIX, '');

    if (!value) return;

    this.add(s, line, {
      kind: 'message',
      role,
      tech,
      channel: value,
      label: `${tech}:${value}`,
      resolved: !OPENING_BRACE.test(value),
      hints: ch.hints,
      ...extra,
    });
  }

  private smallrye(s: Site, line: number, dir: string, channel: string): void {
    const cfg = this.ix.projects.find((p) => p.id === s.file.project)!.config;
    const topic = cfg[`mp.messaging.${dir}.${channel}.topic`] ?? channel;

    this.msg(s, line, dir === 'incoming' ? 'subscribe' : 'publish', 'kafka', {
      value: topic,
      hints: [channel],
      complete: true,
    });
  }

  /** Le transport NestJS se déclare au bootstrap : on le cherche dans le module entier. */
  private nestTransport(f: FileFacts): string {
    for (const g of this.ix.files)
      if (g.project === f.project)
        for (const u of [g.top, ...g.functions, ...g.types.flatMap((t) => t.methods)]) {
          const m = NEST_TRANSPORT.exec(u.body + u.calls.map((c) => c.args.map((a) => a.text).join()).join());

          if (m) return m[1] === 'RMQ' ? 'rabbitmq' : m[1].toLowerCase();
        }

    return 'kafka';
  }

  private amqp(s: Site, c: Call): void {
    const [a0, a1, a2] = c.args;

    if (AMQP_PUBLISH_METHOD.test(c.name) && a1) {
      const ex = this.str(a0, s).value;
      const rk = this.str(a1, s);

      this.msg(s, c.line, 'publish', 'rabbitmq', rk.value ? rk : this.str(a0, s), {
        exchange: ex || undefined,
      });
    }

    if (c.name === 'sendToQueue' && a0) this.msg(s, c.line, 'publish', 'rabbitmq', this.str(a0, s));
    if (AMQP_CONSUME_METHOD.test(c.name) && a0) this.msg(s, c.line, 'subscribe', 'rabbitmq', this.str(a0, s));
    if (AMQP_BIND_METHOD.test(c.name) && a1)
      this.bindings.push({
        queue: this.str(a0, s).value,
        exchange: this.str(a1, s).value,
        key: a2 ? this.str(a2, s).value : '',
      });
  }

  private payloadType(s: Site, a: Arg | undefined): string | undefined {
    if (!a) return undefined;

    return (
      NEW_TYPE.exec(a.text)?.[1] ??
      s.fn.params.find((p) => p.name === a.text)?.type ??
      NEW_TYPE.exec(s.fn.locals[a.text]?.text ?? '')?.[1]
    );
  }

  private rustContract(s: Site, fn: Fn): Partial<InterfacePoint> {
    const body = fn.params.find((p) => JSON_PARAMETER.test(p.type))?.type;

    return this.contract(
      s,
      body,
      fn.ret && JSON_RETURN.test(fn.ret) ? JSON_RETURN_CONTENT.exec(fn.ret)![1] : undefined,
    );
  }
}

// ---------------------------------------------------------------- Appariement

const NOISE =
  /^(url|uri|base|host|hostname|api|service|services|svc|http|https|endpoint|env|process|config|port|client|app|application|server|address|addr|root|v\d+|the|rest|path|id|get)$/;

const tokens = (s: string) =>
  s
    .replace(CAMEL_CASE_BOUNDARY, '$1 $2')
    .toLowerCase()
    .split(NON_ALPHANUMERIC)
    .filter((t) => t && !NOISE.test(t))
    .map((t) => t.replace(PLURAL_S, ''));

export function projectFromHints(projects: Project[], hints: string[], host?: string): Project | undefined {
  const names = projects.map((p) => ({
    p,
    sets: [p.name, ...p.aliases].map((n) => ({ raw: n.toLowerCase(), t: tokens(n) })),
  }));

  if (host) {
    const h = host.toLowerCase();
    const exact = names.find((n) => n.sets.some((s) => s.raw === h || s.raw === h.split('.')[0]));

    if (exact) return exact.p;
  }

  let best: { p: Project; score: number } | undefined;

  for (const h of host ? [host, ...hints] : hints) {
    const t = tokens(h);

    for (const n of names)
      for (const s of n.sets) {
        if (!s.t.length || !s.t.every((x) => t.includes(x))) continue;
        if (!best || s.t.length > best.score) best = { p: n.p, score: s.t.length };
      }
  }

  return best?.p;
}

export const channelMatches = (pattern: string, channel: string, tech: string): boolean => {
  if (pattern === channel) return true;
  if (tech !== 'nats' && tech !== 'mqtt' && tech !== 'rabbitmq') return false;

  const re = pattern
    .split(TOPIC_SEPARATOR)
    .map((s) =>
      s === '*' || s === '+' ? '[^./]+' : s === '>' || s === '#' ? '.*' : escapeAll(s, REGEX_SPECIAL),
    )
    .join('[./]');

  return new RegExp(`^${re}$`).test(channel);
};

/** Route fournie par un autre module qui répond à cet appel. */
export function matchHttp(
  points: InterfacePoint[],
  projects: Project[],
  call: InterfacePoint,
): { server: InterfacePoint; confidence: Confidence }[] {
  const target = projectFromHints(
    projects.filter((p) => p.files > 0),
    call.hints,
    call.host,
  );

  const c = points
    .filter(
      (p) =>
        p.kind === 'http' &&
        p.role === 'server' &&
        (p.method === call.method || p.method === 'ANY' || call.method === 'ANY'),
    )
    .map((server) => ({ server, score: matchPath(server.path!, call.path!) }))
    .filter((x) => x.score > 0);

  if (target) {
    const own = c.filter((x) => x.server.project === target.id).sort((a, b) => b.score - a.score)[0];

    if (own) return [{ server: own.server, confidence: 'haute' }];
    if (points.some((p) => p.kind === 'http' && p.role === 'server' && p.project === target.id)) return [];
  }

  return matchWithoutHint(call, target, c, points);
}

function matchWithoutHint(
  call: InterfacePoint,
  target: Project | undefined,
  c: { server: InterfacePoint; score: number }[],
  points: InterfacePoint[],
): { server: InterfacePoint; confidence: Confidence }[] {
  // Hôte littéral inconnu : API externe, on ne devine pas.
  if (call.host && !target) return [];
  // Il faut au moins un segment littéral en commun, sinon `/{}` correspondrait à tout.
  const good = c.filter((x) => x.score >= SURE_MATCH).sort((a, b) => b.score - a.score);
  let top = good.filter((x) => x.score === good[0].score);

  if (top.length > 1) {
    // À égalité : celui que l'appelant contient, sinon celui auquel il parle déjà sans ambiguïté.
    const inner = top.filter(
      (x) => x.server.project === call.project || x.server.project.startsWith(`${call.project}/`),
    );

    const others = points.filter(
      (p) => p.kind === 'http' && p.role === 'client' && p.project === call.project && p.path !== call.path,
    );

    const known = inner.length
      ? inner
      : top.filter((x) =>
          others.some((o) =>
            points.some(
              (p) =>
                p.kind === 'http' &&
                p.role === 'server' &&
                p.project === x.server.project &&
                matchPath(p.path!, o.path!) >= SURE_MATCH,
            ),
          ),
        );

    if (known.length) top = known;
  }

  return top.map((x) => ({ server: x.server, confidence: top.length === 1 ? 'moyenne' : 'faible' }));
}

export const messageMatches = (pub: InterfacePoint, sub: InterfacePoint): boolean => {
  if (pub.tech !== sub.tech || !pub.resolved || !sub.resolved) return false;
  if (sub.exchange && pub.exchange)
    return sub.exchange.split('\n').some((b) => {
      const [ex, key] = b.split('|');

      return ex === pub.exchange && (!key || channelMatches(key, pub.channel!, 'rabbitmq'));
    });

  return channelMatches(sub.channel!, pub.channel!, pub.tech);
};

export function linkProjects(points: InterfacePoint[], projects: Project[]): ProjectLink[] {
  const links: ProjectLink[] = [];

  for (const c of points.filter((p) => p.role === 'client')) {
    if (c.kind === 'http') {
      for (const m of matchHttp(points, projects, c))
        if (m.server.project !== c.project)
          links.push({
            from: c.project,
            to: m.server.project,
            kind: 'http',
            label: m.server.label,
            tech: c.tech,
            confidence: m.confidence,
            evidence: [c.loc, m.server.loc],
            target: m.server.key,
          });
    } else
      for (const s of points.filter(
        (p) => p.kind === 'grpc' && p.role === 'server' && p.label === c.label && p.project !== c.project,
      ))
        links.push({
          from: c.project,
          to: s.project,
          kind: 'grpc',
          label: s.label,
          tech: c.tech,
          confidence: 'haute',
          evidence: [c.loc, s.loc],
          target: s.key,
        });
  }

  linkMessages(points, links);

  return links;
}

function linkMessages(points: InterfacePoint[], links: ProjectLink[]): void {
  for (const p of points.filter((x) => x.role === 'publish'))
    for (const s of points.filter(
      (x) => x.role === 'subscribe' && x.project !== p.project && messageMatches(p, x),
    ))
      links.push({
        from: p.project,
        to: s.project,
        kind: 'message',
        label: p.channel!,
        tech: p.tech,
        confidence: 'haute',
        evidence: [p.loc, s.loc],
        channel: `${p.tech}:${p.channel}`,
        target: p.key,
      });
}
