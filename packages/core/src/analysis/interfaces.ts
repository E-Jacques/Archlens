import { escapeAll } from '../text.ts';
import type {
  Argument,
  Call,
  Confidence,
  FileFacts,
  Callable,
  InterfacePoint,
  Project,
  ProjectLink,
  PartialText,
  TypeDeclaration,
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
  callable: Callable;
  type?: TypeDeclaration;
}
const VERBS = /^(get|post|put|delete|patch|head|options)$/;
const lastId = (text: string | undefined) => (text ? (FINAL_NAME.exec(text)?.[1] ?? '') : '');

// ---------------------------------------------------------------- Chemins HTTP

/** `/users/:id`, `/users/{id:\\d+}`, `/users/<id>` → `/users/{}` */
export function normalizePath(path: string): string {
  const text = path
    .replace(QUERY_OR_FRAGMENT, '')
    .replace(BRACED_PARAMETER, '{}')
    .replace(ANGLE_PARAMETER, '{}')
    .replace(COLON_PARAMETER, '{}')
    .replace(WILDCARD, '*');

  return '/' + text.split('/').filter(Boolean).join('/') || '/';
}

const joinPath = (...parts: string[]) => '/' + parts.join('/').split('/').filter(Boolean).join('/');

/** Score de correspondance route ↔ appel ; 0 si incompatible. */
export function matchPath(route: string, call: string): number {
  const segments = route.split('/').filter(Boolean);
  const candidates = call.split('/').filter(Boolean);
  let score = 1;

  for (let index = 0; index < segments.length; index++) {
    if (segments[index] === '*') return score;
    if (candidates[index] === undefined) return 0;
    if (segments[index] === candidates[index]) score += segments[index] === '{}' ? 1 : LITERAL_SEGMENT_SCORE;
    else if (segments[index] === '{}') score += 1;
    else return 0;
  }

  return segments.length === candidates.length ? score : 0;
}

function parseUrl(resolved: Resolved): { path: string; host?: string; hints: string[] } | undefined {
  let value = resolved.value.trim();
  let host: string | undefined;
  const match = URL_WITH_HOST.exec(value);

  if (match) {
    host = match[1].replace(PORT, '');
    value = value.slice(match[0].length);
  } else value = value.replace(LEADING_PLACEHOLDER, '');

  if (!value.startsWith('/')) {
    if (BLANK.test(value)) return undefined;
    value = '/' + value;
  }

  const local = host && LOCAL_HOST.test(host);

  return {
    path: normalizePath(value),
    host: local ? undefined : host,
    hints: [...new Set(resolved.lead ?? resolved.hints)],
  };
}

// ---------------------------------------------------------------- Contrats

const WRAPPERS =
  /^(ResponseEntity|Promise|Json|Result|Optional|Mono|Flux|List|Set|Map|Vec|Array|Option|HttpResponse|Observable|impl|String|Page)$/;

function shapeOf(
  index: Index,
  text: string | undefined,
  from: TypeDeclaration | FileFacts,
  prefix: string,
  depth = 0,
  out: Record<string, string> = {},
): Record<string, string> {
  const file = 'file' in from ? from.file : from.path;
  const type = index.typeIn(text, { file });

  if (!type || depth > 2) return out;
  for (const variant of type.variants) out[`${prefix}.${variant}`] = 'variante';

  for (const field of type.fields) {
    if (field.isStatic || field.name === '=') continue;
    const many = COLLECTION_TYPE.test(field.type);
    const key = `${prefix}.${field.name}${many ? '[]' : ''}`;

    out[key] = field.type;
    if (index.typeIn(field.type, type) !== type) shapeOf(index, field.type, type, key, depth + 1, out);
  }

  return out;
}

// ---------------------------------------------------------------- Routes montées par préfixe

interface Scope {
  file: string;
  start: number;
  variables: string[];
}
interface Mount extends Scope {
  prefix: string;
  target: { file: string; names: string[]; range?: [number, number] };
}

function prefixes(mounts: Mount[], scope: Scope, depth = 0): string[] {
  if (depth > MAX_PATH_DEPTH) return [''];

  const hit = mounts.filter((mount) => {
    const mounted = mount.target;

    if (mounted.file !== scope.file) return false;
    if (mounted.range && scope.start > mounted.range[0] && scope.start < mounted.range[1]) return true;

    return (
      mounted.names.some((name) => scope.variables.includes(name)) &&
      !(mount.file === scope.file && mount.start === scope.start)
    );
  });

  return hit.length
    ? [
        ...new Set(
          hit.flatMap((mount) =>
            prefixes(mounts, mount, depth + 1).map((prefix) => joinPath(prefix, mount.prefix)),
          ),
        ),
      ]
    : [''];
}

// ---------------------------------------------------------------- Extraction

/** Un endroit du code où un point d'interface est écrit. Un même point peut en avoir plusieurs. */
export interface PointSite {
  key: string;
  file: FileFacts;
  callable: Callable;
  type?: TypeDeclaration;
  call?: Call;
  /** Fonction désignée par la route. */ target?: { file: FileFacts; callable: Callable };
  /** La branche qui répond, quand une seule fonction répond à toutes les routes. */ range?: [number, number];
}

const VERB = 'GET|POST|PUT|DELETE|PATCH|HEAD|OPTIONS';

/** `/^GET \\/vue\\/([0-9a-f]+)$/` → `/vue/{}` */
function fromRegex(source: string): string {
  let text = source.replace(ESCAPED_SLASH, '/').replace(END_ANCHOR, '');

  for (let was = ''; was !== text;) {
    was = text;
    text = text.replace(REGEX_GROUP, '{}');
  }

  return text.replace(REGEX_TOKEN, '{}').replace(REPEATED_PLACEHOLDERS, '{}');
}

/** Routes qu'un serveur sans framework reconnaît lui-même : `if (route === 'GET /api/dossier')`, `if (path.startsWith('/files/'))`. */
function written(
  callable: Callable,
): { method: string; path: string; line: number; range: [number, number] }[] {
  const out: ReturnType<typeof written> = [];

  for (const flow of callable.flows) {
    if (flow.kind !== 'si' || !flow.label) continue;
    const label = flow.label;

    const put = (method: string, path: string) =>
      out.push({ method, path, line: flow.line ?? callable.line, range: [flow.start, flow.end] });

    const both = new RegExp(`(?:(?<![!=])={2,3}|^[\\w.$]+ :)\\s*(['"\`])(${VERB}) (/[^'"\`]*)\\1`).exec(
      label,
    );

    if (both) {
      put(both[2], both[3]);
      continue;
    }

    const expression = PLAIN_WORD.test(label)
      ? callable.locals[label]?.text
      : REGEX_CALL.test(label)
        ? label
        : undefined;
    const hit =
      expression &&
      new RegExp(`^/\\^(?:(${VERB}) )?(\\\\/.*?)\\$?/[a-z]*\\.(?:exec|test)\\(`).exec(expression);

    if (hit) {
      put(hit[1] ?? 'ANY', fromRegex(hit[2]));
      continue;
    }

    const method =
      new RegExp(`method\\s*(?<![!=])={2,3}\\s*['"](${VERB})['"]`, 'i').exec(label)?.[1] ??
      (callable.name === 'shouldInterceptRequest' ? 'GET' : 'ANY');

    const same = PATH_COMPARISON.exec(label);
    const start = PATH_PREFIX_TEST.exec(label);

    if (same) put(method, same[2]);
    else if (start) put(method, `${start[2]}*`);
  }

  // `/` avec une clé dans l'adresse est une variante de `GET /`, pas une route de plus.
  return out.filter(
    (route) =>
      route.method !== 'ANY' ||
      !out.some(
        (otherRoute) =>
          otherRoute.method !== 'ANY' && normalizePath(otherRoute.path) === normalizePath(route.path),
      ),
  );
}

export function findInterfaces(
  index: Index,
  tree: SourceTree,
  allFiles: string[],
  sites: PointSite[] = [],
): InterfacePoint[] {
  return new InterfaceFinder(index, tree, allFiles, sites).run();
}

interface CollectFromMethodInput {
  file: FileFacts;
  callable: Callable;
  type: TypeDeclaration;
  base: Annotation | undefined;
  feign: Annotation | undefined;
  spring: Annotation | undefined;
  nest: Annotation | undefined;
}

interface ReadAnnotationInput {
  file: FileFacts;
  annotation: Annotation;
  callable: Callable;
  feign: Annotation | undefined;
  base: Annotation | undefined;
  site: Site;
  payload: Partial<InterfacePoint>;
  spring: Annotation | undefined;
  nest: Annotation | undefined;
}

interface AddAnnotatedRoutesInput {
  annotation: Annotation;
  callable: Callable;
  file: FileFacts;
  feign: Annotation | undefined;
  base: Annotation | undefined;
  site: Site;
  verb: string;
  payload: Partial<InterfacePoint>;
  spring: Annotation | undefined;
}

interface AddAnnotatedRouteInput {
  feign: Annotation | undefined;
  retrofit: boolean;
  site: Site;
  prefix: Resolved;
  path: Resolved;
  callable: Callable;
  verb: string;
  payload: Partial<InterfacePoint>;
  spring: Annotation | undefined;
  base: Annotation | undefined;
  file: FileFacts;
}

interface AddDeclaredClientInput {
  feign: Annotation | undefined;
  site: Site;
  prefix: Resolved;
  path: Resolved;
  callable: Callable;
  verb: string;
  payload: Partial<InterfacePoint>;
}

interface AddSpringRouteInput {
  file: FileFacts;
  site: Site;
  callable: Callable;
  spring: Annotation | undefined;
  verb: string;
  prefix: Resolved;
  path: Resolved;
  payload: Partial<InterfacePoint>;
}

interface AddNestRouteInput {
  annotation: Annotation;
  nest: Annotation;
  site: Site;
  callable: Callable;
  payload: Partial<InterfacePoint>;
}

interface CollectTypeScriptInput {
  file: FileFacts;
  local: (name: string) => Local;
  callable: Callable;
  type: TypeDeclaration | undefined;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  scopeOf: (call: Call) => Scope;
}

interface CollectTsCallInput {
  call: Call;
  web: boolean;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  scopeOf: (call: Call) => Scope;
  callable: Callable;
  isRouter: (receiver: string | undefined) => boolean;
  file: FileFacts;
  instance: (receiver: string | undefined) => { base?: Resolved } | undefined;
  type: TypeDeclaration | undefined;
  httpLibrary: boolean;
}

interface AddRouterCallInput {
  call: Call;
  web: boolean;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  scopeOf: (call: Call) => Scope;
  callable: Callable;
  firstArgument: Argument;
  isRouter: (receiver: string | undefined) => boolean;
  file: FileFacts;
  instance: (receiver: string | undefined) => { base?: Resolved } | undefined;
  type: TypeDeclaration | undefined;
  httpLibrary: boolean;
}

interface CollectFetchInput {
  call: Call;
  firstArgument: Argument;
  callable: Callable;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  secondArgument: Argument;
}

interface AddClientCallInput {
  instance: (receiver: string | undefined) => { base?: Resolved } | undefined;
  call: Call;
  type: TypeDeclaration | undefined;
  httpLibrary: boolean;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  firstArgument: Argument;
}

interface AddFastifyRoutesInput {
  call: Call;
  firstArgument: Argument;
  isRouter: (receiver: string | undefined) => boolean;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  scopeOf: (call: Call) => Scope;
}

interface CollectRustCallInput {
  call: Call;
  web: boolean;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  file: FileFacts;
  scopeOf: (call: Call) => Scope;
  callable: Callable;
  usesReqwest: boolean;
}

interface CollectTsMessagesInput {
  file: FileFacts;
  call: Call;
  firstArgument: Argument;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  type: TypeDeclaration | undefined;
}

interface CollectJavaMessagesInput {
  type: TypeDeclaration | undefined;
  receiver: string;
  callable: Callable;
  call: Call;
  firstArgument: Argument;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  file: FileFacts;
  stream: boolean;
  secondArgument: Argument;
}

interface AddJavaClientInput {
  REST: Record<string, string>;
  call: Call;
  firstArgument: Argument;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  secondArgument: Argument;
  receiver: string;
  baseCall: Resolved;
  file: FileFacts;
  callable: Callable;
}

interface AddAxumRoutesInput {
  resource: string | undefined;
  firstArgument: Argument;
  secondArgument: Argument;
  scoped: string | undefined;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  file: FileFacts;
  call: Call;
  scopeOf: (call: Call) => Scope;
}

interface AddAxumRouteInput {
  match: RegExpExecArray;
  file: FileFacts;
  call: Call;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  scopeOf: (call: Call) => Scope;
  path: string;
}

interface AddMountInput {
  isRegistry: boolean;
  secondArgument: Argument;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  call: Call;
  firstArgument: Argument;
  file: FileFacts;
  scopeOf: (call: Call) => Scope;
}

interface AddRustMountsInput {
  target: Argument;
  callable: Callable;
  file: FileFacts;
  scopeOf: (call: Call) => Scope;
  call: Call;
  prefix: string;
}

interface CollectRustClientsInput {
  usesReqwest: boolean;
  call: Call;
  firstArgument: Argument;
  receiver: string;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  secondArgument: Argument;
  file: FileFacts;
}

interface AddRouteInput {
  file: FileFacts;
  call: Call;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  scopeOf: (call: Call) => Scope;
  path: string;
}

interface AddChainedRouteInput {
  call: Call;
  unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration };
  scopeOf: (call: Call) => Scope;
  callable: Callable;
  chain: RegExpExecArray;
}

class InterfaceFinder {
  private readonly sites: PointSite[];
  private readonly index: Index;
  private readonly tree: SourceTree;
  private readonly allFiles: string[];
  private now: Pick<PointSite, 'call' | 'target' | 'range'> = {};
  private readonly out = new Map<string, InterfacePoint>();
  // ---- Annotations et décorateurs (Spring, JAX-RS, Feign, NestJS, attributs Rust)
  private readonly HTTP_ANNOTATION = HTTP_MAPPING_ANNOTATION;
  // ---- Routes et clients impératifs
  private readonly mounts: Mount[] = [];
  private readonly routes: {
    call?: Call;
    target?: PointSite['target'];
    site: Site;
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
  private readonly protoServices = new Map<
    string,
    { file: string; line: number; packageName: string; project: string; rpcs: Record<string, string> }
  >();

  constructor(index: Index, tree: SourceTree, allFiles: string[], sites: PointSite[] = []) {
    this.sites = sites;
    this.index = index;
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

    return [...this.out.values()].sort((first, serverPoint) => first.key.localeCompare(serverPoint.key));
  }

  private collectAnnotated(): void {
    for (const type of this.index.types) {
      this.collectFromType(type);
    }
  }

  private collectFromType(type: TypeDeclaration): void {
    const file = this.index.byPath.get(type.file)!;
    const annotationNamed = (pattern: RegExp) =>
      type.annotations.find((annotation) => pattern.test(annotation.name));
    const feign = annotationNamed(HTTP_CLIENT_ANNOTATION);
    const nest = file.lang === 'typescript' ? annotationNamed(NEST_CONTROLLER) : undefined;
    const spring = file.lang === 'java' ? annotationNamed(SPRING_CONTROLLER) : undefined;
    const base = annotationNamed(BASE_PATH_ANNOTATION);

    for (const callable of type.methods) {
      this.collectFromMethod({ file, callable: callable, type: type, base, feign, spring, nest });
    }

    for (const field of type.fields)
      for (const annotation of field.annotations)
        if (annotation.name === 'Channel')
          this.smallrye(
            { file, callable: file.top, type: type },
            field.line,
            'outgoing',
            this.evaluate(annotation.properties.value, { file, callable: file.top }).value,
          );
  }

  private collectFromMethod({
    file,
    callable: callable,
    type: type,
    base,
    feign,
    spring,
    nest,
  }: CollectFromMethodInput): void {
    const site: Site = { file, callable: callable, type: type };

    const payload = this.contract(
      site,
      (
        callable.parameters.find((parameter) =>
          parameter.annotations.some((annotation) => BODY_ANNOTATION.test(annotation.name)),
        ) ??
        (base?.name === 'Path'
          ? callable.parameters.find((parameter) => !parameter.annotations.length)
          : undefined)
      )?.type,
      callable.returnType,
    );

    for (const annotation of callable.annotations) {
      this.readAnnotation({
        file,
        annotation: annotation,
        callable: callable,
        feign,
        base,
        site: site,
        payload,
        spring,
        nest,
      });
    }
  }

  private readAnnotation({
    file,
    annotation: annotation,
    callable: callable,
    feign,
    base,
    site: site,
    payload,
    spring,
    nest,
  }: ReadAnnotationInput): void {
    // --- HTTP
    if (file.lang === 'java') {
      const verb =
        this.HTTP_ANNOTATION.exec(annotation.name)?.[1] ??
        (annotation.name === 'RequestMapping'
          ? (REQUEST_METHOD.exec(annotation.text)?.[1] ?? 'ANY')
          : JAXRS_METHOD.test(annotation.name)
            ? annotation.name
            : undefined);

      if (verb) {
        this.addAnnotatedRoutes({
          annotation: annotation,
          callable: callable,
          file,
          feign,
          base,
          site: site,
          verb,
          payload,
          spring,
        });
      }
    } else if (file.lang === 'typescript' && nest) {
      this.addNestRoute({ annotation: annotation, nest, site: site, callable: callable, payload });
    }

    this.readMessageAnnotation(annotation, site, callable, file);
  }

  private addAnnotatedRoutes({
    annotation: annotation,
    callable: callable,
    file,
    feign,
    base,
    site: site,
    verb,
    payload,
    spring,
  }: AddAnnotatedRoutesInput): void {
    const own = annotation.properties.value ?? annotation.properties.path ?? annotation.properties.url;
    const sub = callable.annotations.find((annotation) => annotation.name === 'Path')?.properties.value;
    const retrofit = this.imports(file, RETROFIT_PACKAGE);

    const prefixArgument = feign
      ? (feign.properties.path ?? feign.properties.url ?? base?.properties.value)
      : (base?.properties.value ?? base?.properties.path);

    for (const prefix of prefixArgument
      ? this.many(prefixArgument, site)
      : [{ value: '', hints: [], complete: true } as Resolved])
      for (const resolved of own || sub
        ? this.many(own ?? sub, site)
        : [{ value: '', hints: [], complete: true } as Resolved]) {
        this.addAnnotatedRoute({
          feign,
          retrofit,
          site: site,
          prefix: prefix,
          path: resolved,
          callable: callable,
          verb,
          payload,
          spring,
          base,
          file,
        });
      }
  }

  private addAnnotatedRoute({
    feign,
    retrofit,
    site: site,
    prefix: prefix,
    path: resolved,
    callable: callable,
    verb,
    payload,
    spring,
    base,
    file,
  }: AddAnnotatedRouteInput): void {
    if (feign || retrofit) {
      this.addDeclaredClient({
        feign,
        site: site,
        prefix: prefix,
        path: resolved,
        callable: callable,
        verb,
        payload,
      });
    } else if (spring || base) {
      this.addSpringRoute({
        file,
        site: site,
        callable: callable,
        spring,
        verb,
        prefix: prefix,
        path: resolved,
        payload,
      });
    }
  }

  private addDeclaredClient({
    feign,
    site: site,
    prefix: prefix,
    path: resolved,
    callable: callable,
    verb,
    payload,
  }: AddDeclaredClientInput): void {
    const name = this.evaluate(
      feign?.properties.name ?? feign?.properties.value ?? feign?.properties.configKey,
      site,
    );

    const url = parseUrl({
      value: `${prefix.value.replace(TRAILING_SLASH, '')}/${resolved.value.replace(LEADING_SLASH, '')}`,
      hints: [...prefix.hints, ...resolved.hints],
      complete: true,
    });

    if (url)
      this.http(
        site,
        callable.line,
        'client',
        feign ? (feign.name === 'FeignClient' ? 'Feign' : 'client déclaratif') : 'Retrofit',
        verb,
        url.path,
        {
          host: url.host ?? (feign?.name === 'FeignClient' ? name.value : undefined),
          hints: [...url.hints, ...name.hints],
          ...payload,
        },
      );
  }

  private addSpringRoute({
    file,
    site: site,
    callable: callable,
    spring,
    verb,
    prefix: prefix,
    path: resolved,
    payload,
  }: AddSpringRouteInput): void {
    const context =
      this.index.projects.find((project) => project.id === file.project)!.config[
        'server.servlet.context-path'
      ] ?? '';

    this.http(
      site,
      callable.line,
      'server',
      spring ? 'Spring' : 'JAX-RS',
      verb,
      joinPath(context, prefix.value, resolved.value),
      payload,
    );
  }

  private readMessageAnnotation(
    annotation: Annotation,
    site: Site,
    callable: Callable,
    file: FileFacts,
  ): void {
    // --- Messages
    const props = annotation.properties;

    const sub = (tech: string, argument: Argument | undefined) =>
      this.many(argument, site).forEach((resolved) =>
        this.addMessage(
          site,
          callable.line,
          'subscribe',
          tech,
          resolved,
          this.contract(site, callable.parameters[0]?.type, undefined),
        ),
      );

    if (file.lang === 'java') {
      if (annotation.name === 'KafkaListener') sub('kafka', props.topics ?? props.topicPattern);
      if (annotation.name === 'RabbitListener') sub('rabbitmq', props.queues ?? props.queuesToDeclare);
      if (annotation.name === 'JmsListener') sub('jms', props.destination);
      if (annotation.name === 'SqsListener') sub('sqs', props.value ?? props.queueNames);
      if (annotation.name === 'PulsarListener') sub('pulsar', props.topics);
      if (REACTIVE_CHANNEL_ANNOTATION.test(annotation.name))
        this.smallrye(
          site,
          callable.line,
          annotation.name === 'Incoming' ? 'incoming' : 'outgoing',
          this.evaluate(props.value, site).value,
        );
    } else if (file.lang === 'typescript' && NEST_MESSAGE_PATTERN.test(annotation.name))
      sub(this.nestTransport(file), annotation.argumentList[0]);
  }

  private addNestRoute({
    annotation: annotation,
    nest,
    site: site,
    callable: callable,
    payload,
  }: AddNestRouteInput): void {
    const verb = NEST_ROUTE_DECORATOR.exec(annotation.name)?.[1];
    const prefix = nest.properties.path ?? nest.argumentList[0];

    if (verb)
      for (const resolved of this.many(annotation.argumentList[0], site).length
        ? this.many(annotation.argumentList[0], site)
        : [{ value: '', hints: [], complete: true }])
        this.http(
          site,
          callable.line,
          'server',
          'NestJS',
          verb === 'All' ? 'ANY' : verb,
          joinPath(prefix?.properties ? '' : this.evaluate(prefix, site).value, resolved.value),
          payload,
        );
  }

  private collectUnits(): void {
    for (const unit of this.index.units()) {
      this.collectFromUnit(unit);
    }
  }

  private collectFromUnit(unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration }): void {
    this.now = {};
    const { file, callable: callable, type } = unit;

    const scopeOf = (call: Call): Scope => {
      const root = LEADING_IDENTIFIER.exec(call.receiver ?? '')?.[0];
      const holder = Object.entries(callable.locals).find(
        ([, local]) => call.start >= local.start && call.end <= local.end,
      )?.[0];

      return {
        file: file.path,
        start: call.start,
        variables: [
          lastId(call.receiver),
          root,
          holder,
          callable.name,
          callable.name === '<module>' ? '' : 'default',
        ].filter(Boolean) as string[],
      };
    };

    const local = (name: string) => callable.locals[name] ?? file.top.locals[name];

    if (file.lang === 'typescript') {
      this.collectTypeScript({ file, local, callable: callable, type, unit: unit, scopeOf });
    }

    if (
      file.lang === 'typescript'
        ? this.imports(file, NODE_HTTP_PACKAGE)
        : callable.name === 'shouldInterceptRequest'
    )
      for (const route of written(callable)) {
        this.now = { range: route.range };
        this.http(
          unit,
          route.line,
          'server',
          file.lang === 'java' ? 'WebView' : 'Node',
          route.method,
          route.path,
        );
      }

    if (file.lang === 'java') {
      this.collectJava(callable, type, file, unit);
    }

    if (file.lang === 'rust') {
      this.collectRust(file, callable, unit, scopeOf);
    }
  }

  private collectJava(
    callable: Callable,
    type: TypeDeclaration | undefined,
    file: FileFacts,
    unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration },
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

    const baseCall = [callable, ...(type?.methods ?? [])].flatMap((callable) =>
      callable.calls
        .filter((call) => call.name === 'baseUrl' && call.argumentList.length)
        .map((call) => this.index.evaluate(call.argumentList[0].string, file, callable, type)),
    )[0];

    const stream = this.imports(file, KAFKA_STREAMS_PACKAGE);

    for (const call of callable.calls) {
      this.now = { call: call };
      const [firstArgument, secondArgument] = call.argumentList;
      const receiver = call.receiver ?? '';

      this.addJavaClient({
        REST,
        call: call,
        firstArgument: firstArgument,
        unit: unit,
        secondArgument: secondArgument,
        receiver: receiver,
        baseCall,
        file,
        callable: callable,
      });

      this.collectJavaMessages({
        type,
        receiver: receiver,
        callable: callable,
        call: call,
        firstArgument: firstArgument,
        unit: unit,
        file,
        stream,
        secondArgument: secondArgument,
      });
    }
  }

  private collectTypeScript({
    file,
    local,
    callable: callable,
    type,
    unit: unit,
    scopeOf,
  }: CollectTypeScriptInput): void {
    const web = this.imports(file, WEB_PACKAGE);

    const httpLibrary = this.imports(file, HTTP_CLIENT_PACKAGE);

    const isRouter = (receiver: string | undefined) => {
      const id = lastId(receiver);
      const label = local(id)?.text;

      if (label && ROUTER_CREATION.test(label)) return true;
      const path = callable.parameters.find((parameter) => parameter.name === id)?.type;

      if (path && ROUTER_TYPE.test(path)) return true;

      return web && !label?.includes('axios') && ROUTER_NAME.test(id);
    };

    /** Instance axios et son baseURL éventuel. */
    const instance = (receiver: string | undefined): { base?: Resolved } | undefined => {
      return this.findHttpInstance(receiver, file, type, callable);
    };

    for (const call of callable.calls) {
      this.collectTsCall({
        call: call,
        web,
        unit: unit,
        scopeOf,
        callable: callable,
        isRouter,
        file,
        instance,
        type,
        httpLibrary: httpLibrary,
      });
    }
  }

  private collectTsCall({
    call: call,
    web,
    unit: unit,
    scopeOf,
    callable: callable,
    isRouter,
    file,
    instance,
    type,
    httpLibrary: httpLibrary,
  }: CollectTsCallInput): void {
    this.now = { call: call };
    const [firstArgument, secondArgument] = call.argumentList;

    if (
      this.addRouterCall({
        call: call,
        web,
        unit: unit,
        scopeOf,
        callable: callable,
        firstArgument: firstArgument,
        isRouter,
        file,
        instance,
        type,
        httpLibrary: httpLibrary,
      })
    )
      return;

    this.collectFetch({
      call: call,
      firstArgument: firstArgument,
      callable: callable,
      unit: unit,
      secondArgument: secondArgument,
    });

    if (!call.receiver && HTTP_CLIENT_FUNCTION.test(call.name) && firstArgument) {
      const properties = firstArgument.properties ?? secondArgument?.properties;

      this.client(
        unit,
        call.line,
        call.name,
        properties?.method ? this.evaluate(properties.method, unit).value : 'GET',
        this.evaluate(firstArgument.properties ? firstArgument.properties.url : firstArgument, unit),
      );
    }

    this.addFastifyRoutes({ call: call, firstArgument: firstArgument, isRouter, unit: unit, scopeOf });
    // Montages : app.use('/x', router) ; fastify.register(plugin, { prefix }) ; app.route('/x', sub)
    const isRegistry = call.name === 'register';

    if (ROUTER_MOUNT.test(call.name) && call.argumentList.length && isRouter(call.receiver)) {
      this.addMount({
        isRegistry: isRegistry,
        secondArgument: secondArgument,
        unit: unit,
        call: call,
        firstArgument: firstArgument,
        file,
        scopeOf,
      });
    }

    this.collectTsMessages({ file, call: call, firstArgument: firstArgument, unit: unit, type });
  }

  private addRouterCall({
    call: call,
    web,
    unit: unit,
    scopeOf,
    callable: callable,
    firstArgument: firstArgument,
    isRouter,
    file,
    instance,
    type,
    httpLibrary: httpLibrary,
  }: AddRouterCallInput): boolean {
    if (call.receiver && (VERBS.test(call.name) || call.name === 'all')) {
      const chain = ROUTE_CALL.exec(call.receiver);

      if (chain && web) {
        this.addChainedRoute({ call: call, unit: unit, scopeOf, callable: callable, chain });

        return true;
      }

      if (firstArgument?.string && call.argumentList.length >= 2 && isRouter(call.receiver)) {
        const path = this.evaluate(firstArgument, unit).value;

        if (ROUTE_PATH.test(path)) {
          this.addRoute({ file, call: call, unit: unit, scopeOf, path: path });

          return true;
        }
      }

      if (firstArgument?.string && !isRouter(call.receiver)) {
        this.addClientCall({
          instance,
          call: call,
          type,
          httpLibrary: httpLibrary,
          unit: unit,
          firstArgument: firstArgument,
        });
      }
    }

    return false;
  }

  private addRoute({ file, call: call, unit: unit, scopeOf, path: path }: AddRouteInput): void {
    const tech = this.imports(file, FASTIFY_PACKAGE)
      ? 'Fastify'
      : this.imports(file, HONO_PACKAGE)
        ? 'Hono'
        : this.imports(file, KOA_PACKAGE)
          ? 'Koa'
          : 'Express';

    const host = call.argumentList[call.argumentList.length - 1].text;

    // `router.post<Params, Res, Body>` ou gestionnaire typé : trop variable pour en déduire un contrat fiable.
    this.routes.push({
      call: call,
      site: unit,
      line: call.line,
      scope: scopeOf(call),
      tech,
      method: call.name === 'all' ? 'any' : call.name,
      path: path,
      handler: HANDLER_REFERENCE.test(host) ? host : undefined,
      payload: {},
    });
  }

  private addChainedRoute({
    call: call,
    unit: unit,
    scopeOf,
    callable: callable,
    chain,
  }: AddChainedRouteInput): void {
    this.routes.push({
      call: call,
      site: unit,
      line: call.line,
      scope: { ...scopeOf(call), variables: [LEADING_WORD.exec(call.receiver!)![0], callable.name] },
      tech: 'Express',
      method: call.name,
      path: chain[2],
      payload: {},
    });
  }

  private collectFetch({
    call: call,
    firstArgument: firstArgument,
    callable: callable,
    unit: unit,
    secondArgument: secondArgument,
  }: CollectFetchInput): void {
    // `const post = (to, body) => fetch(to, …)`, écrite dans la fonction : l'adresse est chez ceux qui l'appellent.
    const wrap =
      !call.receiver && call.name === 'fetch' && firstArgument
        ? Object.entries(callable.closures ?? {}).find(
            ([, closure]) =>
              closure.parameters.includes(firstArgument.text) &&
              call.start >= closure.start &&
              call.end <= closure.end,
          )
        : undefined;

    const users = wrap
      ? callable.calls.filter(
          (call) =>
            !call.receiver &&
            call.name === wrap[0] &&
            call.argumentList[wrap[1].parameters.indexOf(firstArgument.text)],
        )
      : [];

    for (const call of users) {
      this.now = { call: call };

      this.client(
        unit,
        call.line,
        'fetch',
        this.verbOf(secondArgument, unit),
        this.evaluate(call.argumentList[wrap![1].parameters.indexOf(firstArgument.text)], unit),
      );
    }

    if (!call.receiver && call.name === 'fetch' && firstArgument && !users.length)
      this.client(
        unit,
        call.line,
        'fetch',
        this.verbOf(secondArgument, unit),
        this.evaluate(firstArgument, unit),
      );
  }

  private addClientCall({
    instance,
    call: call,
    type,
    httpLibrary: httpLibrary,
    unit: unit,
    firstArgument: firstArgument,
  }: AddClientCallInput): void {
    const otherInstance = instance(call.receiver);
    const id = lastId(call.receiver);
    const fieldType = type?.fields.find((field) => field.name === id)?.type ?? '';

    if (otherInstance || HTTP_CLIENT_TYPE.test(fieldType) || (httpLibrary && HTTP_CLIENT_NAME.test(id)))
      this.client(
        unit,
        call.line,
        NEST_HTTP_SERVICE.test(fieldType)
          ? 'HttpService'
          : ANGULAR_HTTP_CLIENT.test(fieldType)
            ? 'HttpClient'
            : otherInstance || AXIOS_NAME.test(id)
              ? 'axios'
              : id,
        call.name,
        this.evaluate(firstArgument, unit),
        otherInstance?.base,
      );
  }

  private addFastifyRoutes({
    call: call,
    firstArgument: firstArgument,
    isRouter,
    unit: unit,
    scopeOf,
  }: AddFastifyRoutesInput): void {
    if (call.name === 'route' && firstArgument?.properties?.url && isRouter(call.receiver))
      for (const argument of firstArgument.properties.method?.items ?? [firstArgument.properties.method])
        this.routes.push({
          call: call,
          site: unit,
          line: call.line,
          scope: scopeOf(call),
          tech: 'Fastify',
          method: this.evaluate(argument, unit).value || 'any',
          path: this.evaluate(firstArgument.properties.url, unit).value,
          payload: {},
        });
  }

  private collectRust(
    file: FileFacts,
    callable: Callable,
    unit: { file: FileFacts; callable: Callable; type?: TypeDeclaration },
    scopeOf: (call: Call) => Scope,
  ): void {
    const actix = this.imports(file, RUST_MACRO_WEB_PACKAGE);

    for (const annotation of callable.annotations)
      if (
        VERBS.test(annotation.name) &&
        (actix || RUST_MACRO_WEB_PATH.test(annotation.text)) &&
        annotation.argumentList[0]?.string
      )
        this.routes.push({
          site: unit,
          line: callable.line,
          scope: { file: file.path, start: -1, variables: [callable.name] },
          tech: this.imports(file, ROCKET_PACKAGE) ? 'Rocket' : 'actix-web',
          method: annotation.name,
          path: this.evaluate(annotation.argumentList[0], unit).value,
          handler: callable.name,
          payload: this.rustContract(unit, callable),
        });
    const web = this.imports(file, RUST_WEB_PACKAGE);

    // `reqwest::get(…)` s'écrit souvent en chemin complet, sans `use`.
    const usesReqwest =
      this.imports(file, RUST_HTTP_CLIENT_PACKAGE) ||
      callable.calls.some((call) => RUST_HTTP_CLIENT_CALL.test(call.receiver ?? ''));

    for (const call of callable.calls) {
      this.collectRustCall({
        call: call,
        web,
        unit: unit,
        file,
        scopeOf,
        callable: callable,
        usesReqwest: usesReqwest,
      });
    }
  }

  private collectRustCall({
    call: call,
    web,
    unit: unit,
    file,
    scopeOf,
    callable: callable,
    usesReqwest: usesReqwest,
  }: CollectRustCallInput): void {
    this.now = { call: call };
    const [firstArgument, secondArgument] = call.argumentList;
    const receiver = call.receiver ?? '';
    const scoped = ACTIX_SCOPE.exec(receiver)?.[1];
    const result = ACTIX_RESOURCE.exec(receiver)?.[1];

    if (web && call.name === 'route' && (secondArgument || result !== undefined)) {
      this.addAxumRoutes({
        resource: result,
        firstArgument: firstArgument,
        secondArgument: secondArgument,
        scoped,
        unit: unit,
        file,
        call: call,
        scopeOf,
      });
    }

    if (web && RUST_ROUTER_MOUNT.test(call.name) && firstArgument) {
      const withPath = RUST_PREFIXED_MOUNT.test(call.name);
      const argument = withPath ? secondArgument : firstArgument;
      const prefix = withPath ? this.evaluate(firstArgument, unit).value : (scoped ?? '');

      if (argument) {
        this.addRustMounts({ target: argument, callable: callable, file, scopeOf, call: call, prefix });
      }
    }

    this.collectRustClients({
      usesReqwest: usesReqwest,
      call: call,
      firstArgument: firstArgument,
      receiver: receiver,
      unit: unit,
      secondArgument: secondArgument,
      file,
    });
  }

  private findHttpInstance(
    receiver: string | undefined,
    file: FileFacts,
    type: TypeDeclaration | undefined,
    callable: Callable,
  ): { base?: Resolved } | undefined {
    const id = lastId(receiver);

    const inRange = (callable: Callable, start: number, end: number) => {
      const call = callable.calls.find(
        (call) =>
          call.name === 'create' && AXIOS.test(call.receiver ?? '') && call.start >= start && call.end <= end,
      );

      return (
        call && {
          base: call.argumentList[0]?.properties?.baseURL
            ? this.index.evaluate(call.argumentList[0].properties.baseURL.string, file, callable, type)
            : undefined,
        }
      );
    };

    for (const otherCallable of [callable, file.top]) {
      const local = otherCallable.locals[id];
      const range = local && inRange(otherCallable, local.start, local.end);

      if (range) return range;
    }

    for (const callable of type?.methods ?? []) {
      const as = callable.assigns.find((assign) => assign.field === id);
      const range = as && inRange(callable, as.start, as.end);

      if (range) return range;
    }

    const initial = type?.fields.find((field) => field.name === id)?.initializer;

    if (AXIOS_CREATION.test(initial ?? '')) {
      return this.fieldInstance(type, file);
    }

    return this.findSharedInstance(receiver, id, file);
  }

  private fieldInstance(type: TypeDeclaration | undefined, file: FileFacts): { base?: Resolved } | undefined {
    const call = type!.methods
      .find((callable) => callable.name === '<init>')
      ?.calls.find((call) => AXIOS.test(call.receiver ?? '') && call.name === 'create');

    return {
      base: call?.argumentList[0]?.properties?.baseURL
        ? this.index.evaluate(call.argumentList[0].properties.baseURL.string, file, undefined, type)
        : undefined,
    };
  }

  private findSharedInstance(
    receiver: string | undefined,
    id: string,
    file: FileFacts,
  ): { base?: Resolved } | undefined {
    // Client partagé : `import { ordersApi } from './clients'`.
    const imported = receiver === id ? file.imports.find((imported) => imported.local === id) : undefined;
    const target = imported && this.index.resolveTsImport(imported.source, file.path)?.file;

    const local =
      target?.top.locals[
        imported!.name === 'default'
          ? (target.reexports.find((imported) => imported.local === 'default')?.name ?? '')
          : imported!.name
      ];

    if (local) {
      const call = target!.top.calls.find(
        (call) =>
          call.name === 'create' &&
          AXIOS.test(call.receiver ?? '') &&
          call.start >= local.start &&
          call.end <= local.end,
      );

      if (call)
        return {
          base: call.argumentList[0]?.properties?.baseURL
            ? this.index.evaluate(call.argumentList[0].properties.baseURL.string, target!, target!.top)
            : undefined,
        };
    }

    return undefined;
  }

  private collectTsMessages({
    file,
    call: call,
    firstArgument: firstArgument,
    unit: unit,
    type,
  }: CollectTsMessagesInput): void {
    // --- Messagerie
    const kafka = this.imports(file, KAFKA_PACKAGE) || KAFKA_CLIENT_NAME.test(call.receiver ?? '');

    if (call.name === 'send' && kafka && firstArgument?.properties?.topic)
      this.addMessage(
        unit,
        call.line,
        'publish',
        'kafka',
        this.evaluate(firstArgument.properties.topic, unit),
      );
    if (call.name === 'sendBatch' && firstArgument?.properties?.topicMessages)
      for (const it of firstArgument.properties.topicMessages.items ?? [])
        if (it.properties?.topic)
          this.addMessage(unit, call.line, 'publish', 'kafka', this.evaluate(it.properties.topic, unit));
    if (call.name === 'subscribe' && kafka && firstArgument?.properties)
      [
        ...this.many(firstArgument.properties.topic, unit),
        ...this.many(firstArgument.properties.topics, unit),
      ].forEach((resolved) => this.addMessage(unit, call.line, 'subscribe', 'kafka', resolved));
    const field = type?.fields.find((field) => field.name === lastId(call.receiver));

    if (
      NEST_CLIENT_METHOD.test(call.name) &&
      firstArgument?.string &&
      field &&
      NEST_CLIENT_TYPE.test(field.type)
    )
      this.addMessage(
        unit,
        call.line,
        'publish',
        this.nestTransport(file),
        this.evaluate(firstArgument, unit),
      );
    if (this.imports(file, AMQP_PACKAGE)) this.amqp(unit, call);
    if (this.imports(file, NATS_PACKAGE) && NATS_METHOD.test(call.name) && firstArgument?.string)
      this.addMessage(
        unit,
        call.line,
        call.name === 'subscribe' ? 'subscribe' : 'publish',
        'nats',
        this.evaluate(firstArgument, unit),
      );
    if (this.imports(file, REDIS_PACKAGE) && REDIS_PUBSUB_METHOD.test(call.name) && firstArgument?.string)
      this.addMessage(
        unit,
        call.line,
        PUBLISH_METHOD.test(call.name) ? 'publish' : 'subscribe',
        'redis',
        this.evaluate(firstArgument, unit),
      );
    if (this.imports(file, MQTT_PACKAGE) && PUBSUB_METHOD.test(call.name) && firstArgument?.string)
      this.addMessage(
        unit,
        call.line,
        call.name as 'publish' | 'subscribe',
        'mqtt',
        this.evaluate(firstArgument, unit),
      );
    if (call.isNew && this.imports(file, BULL_PACKAGE) && BULL_CLASS.test(call.name) && firstArgument?.string)
      this.addMessage(
        unit,
        call.line,
        call.name === 'Queue' ? 'publish' : 'subscribe',
        'bullmq',
        this.evaluate(firstArgument, unit),
      );
    if (call.isNew && SQS_COMMAND.test(call.name) && firstArgument?.properties?.QueueUrl)
      this.addMessage(
        unit,
        call.line,
        call.name[0] === 'S' ? 'publish' : 'subscribe',
        'sqs',
        this.evaluate(firstArgument.properties.QueueUrl, unit),
      );
    if (call.isNew && call.name === 'PublishCommand' && firstArgument?.properties?.TopicArn)
      this.addMessage(
        unit,
        call.line,
        'publish',
        'sns',
        this.evaluate(firstArgument.properties.TopicArn, unit),
      );
  }

  private collectJavaMessages({
    type,
    receiver: receiver,
    callable: callable,
    call: call,
    firstArgument: firstArgument,
    unit: unit,
    file,
    stream,
    secondArgument: secondArgument,
  }: CollectJavaMessagesInput): void {
    const receiverType =
      type?.fields.find((field) => field.name === lastId(receiver))?.type ??
      callable.parameters.find((parameter) => parameter.name === lastId(receiver))?.type ??
      '';

    if (
      call.name === 'send' &&
      KAFKA_TEMPLATE_TYPE.test(receiverType || receiver.replace(LEADING_K, 'K')) &&
      firstArgument?.string
    )
      this.addMessage(
        unit,
        call.line,
        'publish',
        'kafka',
        this.evaluate(firstArgument, unit),
        this.contract(
          unit,
          this.payloadType(unit, call.argumentList[call.argumentList.length - 1]),
          undefined,
        ),
      );
    if (call.isNew && call.name === 'ProducerRecord' && firstArgument?.string)
      this.addMessage(unit, call.line, 'publish', 'kafka', this.evaluate(firstArgument, unit));
    if (call.name === 'subscribe' && this.imports(file, KAFKA_CLIENTS_PACKAGE) && firstArgument)
      this.many(firstArgument, unit).forEach((resolved) =>
        this.addMessage(unit, call.line, 'subscribe', 'kafka', resolved),
      );
    if (stream && call.name === 'stream' && firstArgument?.string)
      this.addMessage(unit, call.line, 'subscribe', 'kafka', this.evaluate(firstArgument, unit));
    if (stream && call.name === 'to' && firstArgument?.string)
      this.addMessage(unit, call.line, 'publish', 'kafka', this.evaluate(firstArgument, unit));

    if (
      TEMPLATE_SEND_METHOD.test(call.name) &&
      RABBIT_TYPE.test(receiverType || receiver) &&
      firstArgument?.string
    ) {
      if (call.argumentList.length >= EXCHANGE_KEY_AND_MESSAGE)
        this.addMessage(unit, call.line, 'publish', 'rabbitmq', this.evaluate(secondArgument, unit), {
          exchange: this.evaluate(firstArgument, unit).value,
        });
      else this.addMessage(unit, call.line, 'publish', 'rabbitmq', this.evaluate(firstArgument, unit));
    }

    if (call.name === 'convertAndSend' && JMS_TYPE.test(receiverType || receiver))
      this.addMessage(unit, call.line, 'publish', 'jms', this.evaluate(firstArgument, unit));
    if (SEND_PREFIX.test(call.name) && SQS_TEMPLATE_TYPE.test(receiverType) && firstArgument?.string)
      this.addMessage(unit, call.line, 'publish', 'sqs', this.evaluate(firstArgument, unit));
  }

  private addJavaClient({
    REST,
    call: call,
    firstArgument: firstArgument,
    unit: unit,
    secondArgument: secondArgument,
    receiver: receiver,
    baseCall,
    file,
    callable: callable,
  }: AddJavaClientInput): void {
    if (REST[call.name] && firstArgument)
      this.client(unit, call.line, 'RestTemplate', REST[call.name], this.evaluate(firstArgument, unit));
    else if (call.name === 'exchange' && secondArgument && HTTP_METHOD_CONSTANT.test(secondArgument.text))
      this.client(
        unit,
        call.line,
        'RestTemplate',
        secondArgument.text.split('.').pop()!,
        this.evaluate(firstArgument, unit),
      );
    else if (
      REST_TEMPLATE_VOID_METHOD.test(call.name) &&
      REST_CLIENT_NAME.test(receiver) &&
      firstArgument?.string
    )
      this.client(unit, call.line, 'RestTemplate', call.name, this.evaluate(firstArgument, unit));
    else if (call.name === 'uri' && firstArgument?.string && WEB_CLIENT_CHAIN.test(receiver)) {
      const value = WEB_CLIENT_METHOD.exec(receiver)?.[1] ?? WEB_CLIENT_METHOD_CONSTANT.exec(receiver)![1];

      this.client(unit, call.line, 'WebClient', value, this.evaluate(firstArgument, unit), baseCall);
    } else if (
      call.name === 'create' &&
      receiver === 'URI' &&
      this.imports(file, JAVA_NET_PACKAGE) &&
      callable.calls.some((call) => call.name === 'newBuilder' && JAVA_HTTP_REQUEST.test(call.receiver ?? ''))
    ) {
      const foundCall = callable.calls.find((call) => JAVA_REQUEST_METHOD.test(call.name));

      this.client(
        unit,
        call.line,
        'java.net.http',
        foundCall?.name === 'method'
          ? this.evaluate(foundCall.argumentList[0], unit).value
          : (foundCall?.name ?? 'GET'),
        this.evaluate(firstArgument, unit),
      );
    } else if (call.name === 'url' && this.imports(file, OKHTTP_PACKAGE) && firstArgument?.string) {
      const foundCall = callable.calls.find(
        (call) => LOWERCASE_HTTP_METHOD.test(call.name) && REQUEST_BUILDER.test(call.receiver ?? ''),
      );

      this.client(unit, call.line, 'OkHttp', foundCall?.name ?? 'GET', this.evaluate(firstArgument, unit));
    }
  }

  private addAxumRoutes({
    resource: result,
    firstArgument: firstArgument,
    secondArgument: secondArgument,
    scoped,
    unit: unit,
    file,
    call: call,
    scopeOf,
  }: AddAxumRoutesInput): void {
    const text = (result !== undefined ? firstArgument : secondArgument)?.text ?? '';
    const path = result ?? joinPath(scoped ?? '', this.evaluate(firstArgument, unit).value);

    for (const match of text.matchAll(AXUM_METHOD_HANDLER)) {
      this.addAxumRoute({ match: match, file, call: call, unit: unit, scopeOf, path });
    }
  }

  private addAxumRoute({
    match: match,
    file,
    call: call,
    unit: unit,
    scopeOf,
    path,
  }: AddAxumRouteInput): void {
    const name = match[2].split('::').pop()!;

    // `web::me` : le module départage les fonctions homonymes ; `use web::me` aussi.
    const module =
      match[2].split('::').at(-2) ??
      file.imports
        .find((imported) => imported.local === name)
        ?.source.split('::')
        .pop();

    const same = this.index.files.filter(
      (otherFile) =>
        otherFile.lang === 'rust' &&
        otherFile.project === file.project &&
        otherFile.functions.some((callable) => callable.name === name),
    );

    const foundFile =
      match[2] === name && same.includes(file)
        ? file
        : (same.find((file) => file.module.split('::').pop() === module) ?? same[0]);

    const callable = foundFile?.functions.find((callable) => callable.name === name);

    this.routes.push({
      call: call,
      target: callable && foundFile ? { file: foundFile, callable: callable } : undefined,
      site: unit,
      line: call.line,
      scope: scopeOf(call),
      tech: this.imports(file, ACTIX_PACKAGE) ? 'actix-web' : 'axum',
      method: match[1],
      path,
      handler: name || undefined,
      payload:
        callable && foundFile ? this.rustContract({ file: foundFile, callable: callable }, callable) : {},
    });
  }

  private addMount({
    isRegistry: isRegistry,
    secondArgument: secondArgument,
    unit: unit,
    call: call,
    firstArgument: firstArgument,
    file,
    scopeOf,
  }: AddMountInput): void {
    const prefix = isRegistry
      ? this.evaluate(secondArgument?.properties?.prefix, unit).value
      : call.argumentList.length > 1 &&
          firstArgument.string &&
          LEADING_SLASH.test(this.evaluate(firstArgument, unit).value)
        ? this.evaluate(firstArgument, unit).value
        : '';

    const argument = isRegistry ? firstArgument : call.argumentList[call.argumentList.length - 1];
    const name = LEADING_REFERENCE.exec(argument.text)?.[1];

    if (name) {
      const imported = file.imports.find((imported) => imported.local === name);
      const otherFile = imported && this.index.resolveTsImport(imported.source, file.path)?.file;

      const names = imported
        ? [
            imported.name === '*' ? lastId(argument.text) : imported.name,
            ...(imported.name === 'default' && otherFile
              ? otherFile.reexports
                  .filter((imported) => imported.local === 'default')
                  .map((imported) => imported.name)
              : []),
          ]
        : [name];

      if (otherFile || !imported)
        this.mounts.push({
          ...scopeOf(call),
          prefix,
          target: {
            file: otherFile?.path ?? file.path,
            names,
            range: INLINE_FUNCTION.test(argument.text) ? [argument.start, argument.end] : undefined,
          },
        });
    }
  }

  private addRustMounts({
    target: argument,
    callable: callable,
    file,
    scopeOf,
    call: call,
    prefix,
  }: AddRustMountsInput): void {
    const names =
      argument.text
        .match(WORDS)
        ?.filter((item) => !RUST_ROUTER_WORD.test(item) || item === lastId(argument.text)) ?? [];

    const local = callable.locals[argument.text];

    const files = new Set([
      file.path,
      ...this.index.files
        .filter(
          (otherFile) =>
            otherFile.project === file.project &&
            otherFile.functions.some((callable) => names.includes(callable.name)),
        )
        .map((file) => file.path),
    ]);

    for (const otherFile of files) {
      // `orders::router()` : le segment de module départage les fonctions homonymes.
      const module = MODULE_FUNCTION.exec(argument.text)?.[1];
      const method = this.index.byPath.get(otherFile)!.module;

      if (otherFile !== file.path && module && module !== 'crate' && !method.split('::').includes(module))
        continue;

      this.mounts.push({
        ...scopeOf(call),
        prefix,
        target: {
          file: otherFile,
          names: otherFile === file.path && module && module !== 'crate' && module !== 'Self' ? [] : names,
          range:
            otherFile === file.path
              ? local
                ? [local.start - 1, local.end]
                : [argument.start - 1, argument.end]
              : undefined,
        },
      });
    }
  }

  private collectRustClients({
    usesReqwest: usesReqwest,
    call: call,
    firstArgument: firstArgument,
    receiver: receiver,
    unit: unit,
    secondArgument: secondArgument,
    file,
  }: CollectRustClientsInput): void {
    if (
      usesReqwest &&
      VERBS.test(call.name) &&
      firstArgument?.string &&
      RUST_HTTP_CLIENT_NAME.test(receiver)
    ) {
      const resolved = this.evaluate(firstArgument, unit);

      if (SLASH_OR_BRACE.test(resolved.value))
        this.client(unit, call.line, UREQ_CRATE.test(receiver) ? 'ureq' : 'reqwest', call.name, resolved);
    }

    if (
      usesReqwest &&
      call.name === 'request' &&
      secondArgument?.string &&
      RUST_METHOD_CONSTANT.test(firstArgument.text)
    )
      this.client(
        unit,
        call.line,
        'reqwest',
        firstArgument.text.split('::').pop()!,
        this.evaluate(secondArgument, unit),
      );
    if (call.name === 'to' && RDKAFKA_RECORD.test(receiver))
      this.addMessage(unit, call.line, 'publish', 'kafka', this.evaluate(firstArgument, unit));
    if (call.name === 'subscribe' && this.imports(file, RDKAFKA_CRATE) && firstArgument)
      this.many(firstArgument, unit).forEach((resolved) =>
        this.addMessage(unit, call.line, 'subscribe', 'kafka', resolved),
      );
    if (this.imports(file, LAPIN_CRATE)) this.amqp(unit, call);
    if (this.imports(file, NATS_CRATE) && RUST_NATS_METHOD.test(call.name) && firstArgument?.string)
      this.addMessage(
        unit,
        call.line,
        SUBSCRIBE_METHOD.test(call.name) ? 'subscribe' : 'publish',
        'nats',
        this.evaluate(firstArgument, unit),
      );
    if (this.imports(file, REDIS_CRATE) && PUBSUB_METHOD.test(call.name) && firstArgument?.string)
      this.addMessage(
        unit,
        call.line,
        call.name as 'publish' | 'subscribe',
        'redis',
        this.evaluate(firstArgument, unit),
      );
  }

  private resolveRoutes(): void {
    for (const route of this.routes)
      for (const prefix of ((this.now = { call: route.call, target: route.target }),
      prefixes(this.mounts, route.scope)))
        this.http(route.site, route.line, 'server', route.tech, route.method, joinPath(prefix, route.path), {
          ...route.payload,
          ...(route.handler ? { handler: route.handler } : {}),
        });
  }

  private readProtos(): void {
    for (const [file, source] of this.tree.readAll(this.allFiles.filter((file) => file.endsWith('.proto')))) {
      const clean = source
        .replace(LINE_COMMENT, '')
        .replace(BLOCK_COMMENT, (method) => method.replace(NOT_NEW_LINE, ''));
      const packageName = PROTO_PACKAGE.exec(clean)?.[1] ?? '';

      for (const match of clean.matchAll(PROTO_SERVICE)) {
        let depth = 1;
        let index = match.index + match[0].length;
        const start = index;

        for (; index < clean.length && depth; index++)
          depth += clean[index] === '{' ? 1 : clean[index] === '}' ? -1 : 0;
        const rpcs: Record<string, string> = {};

        for (const match of clean.slice(start, index).matchAll(PROTO_RPC))
          rpcs[`rpc.${match[1]}`] = `${match[2].trim()} → ${match[3].trim()}`;

        this.protoServices.set(match[1], {
          file,
          line: clean.slice(0, match.index).split('\n').length,
          packageName: packageName,
          project: projectOf(this.index.projects, file).id,
          rpcs,
        });
      }
    }
  }

  private collectGrpc(): void {
    if (this.protoServices.size) {
      const rpc = (site: Site, line: number, role: 'server' | 'client', tech: string, name: string) => {
        const proto = this.protoServices.get(name);

        if (proto)
          this.add(site, line, {
            kind: 'grpc',
            role,
            tech,
            label: proto.packageName ? `${proto.packageName}.${name}` : name,
            shape: role === 'server' ? proto.rpcs : {},
          });
      };

      for (const type of this.index.types) {
        this.collectGrpcType(type, rpc);
      }

      for (const unit of this.index.units())
        for (const call of unit.callable.calls) {
          this.now = { call: call };

          const stub = GRPC_STUB_FACTORY.test(call.name) && GRPC_CLASS.exec(call.receiver ?? '')?.[1];

          if (stub) rpc(unit, call.line, 'client', 'grpc-java', stub);

          const clientName = call.isNew
            ? GRPC_NODE_CLIENT.exec(call.name)?.[1]
            : unit.file.lang === 'rust' && RUST_CLIENT_CONSTRUCTOR.test(call.name)
              ? GRPC_RUST_CLIENT.exec(call.receiver ?? '')?.[1]
              : undefined;

          if (clientName)
            rpc(unit, call.line, 'client', unit.file.lang === 'rust' ? 'tonic' : 'grpc-js', clientName);
          if (call.name === 'addService')
            rpc(
              unit,
              call.line,
              'server',
              'grpc-js',
              NEST_GRPC_SERVICE.exec(call.argumentList[0]?.text ?? '')?.[0].replace(SERVICE_SUFFIX, '') ?? '',
            );
          if (call.name === 'getService' && call.argumentList[0]?.string)
            rpc(unit, call.line, 'client', 'NestJS gRPC', this.evaluate(call.argumentList[0], unit).value);
        }
    }
  }

  private collectGrpcType(
    type: TypeDeclaration,
    rpc: (site: Site, line: number, role: 'server' | 'client', tech: string, name: string) => void,
  ): void {
    const file = this.index.byPath.get(type.file)!;
    const site: Site = { file, callable: file.top, type: type };

    for (const parentName of type.extends) {
      const name = GRPC_BASE_CLASS.exec(head(parentName))?.[1];

      if (name)
        this.add(site, type.line, {
          kind: 'grpc',
          role: 'server',
          tech: 'grpc-java',
          handler: type.name,
          label: this.protoServices.get(name)?.packageName
            ? `${this.protoServices.get(name)!.packageName}.${name}`
            : name,
          shape: this.protoServices.get(name)?.rpcs ?? {},
        });
    }

    if (type.lang === 'rust')
      for (const contractName of type.implements)
        if (this.protoServices.has(head(contractName)))
          this.add(site, type.line, {
            kind: 'grpc',
            role: 'server',
            tech: 'tonic',
            handler: type.name,
            label: [this.protoServices.get(head(contractName))!.packageName, head(contractName)]
              .filter(Boolean)
              .join('.'),
            shape: this.protoServices.get(head(contractName))!.rpcs,
          });
    for (const callable of type.methods)
      for (const annotation of callable.annotations)
        if (annotation.name === 'GrpcMethod')
          rpc(
            { file, callable: callable, type: type },
            callable.line,
            'server',
            'NestJS gRPC',
            this.evaluate(annotation.argumentList[0], site).value,
          );
  }

  /** Un client HTTP maison (`get(path) { return this.http.get(join(base, path)) }`) : la requête est chez ses appelants. */
  private unwrapClients(): void {
    // Un client HTTP maison (`get(path) { return this.http.get(join(base, path)) }`) : l'adresse est chez ceux qui l'appellent.
    const resolver = new Resolver(this.index);

    const seen = new Set<Callable>();

    for (let turn = 0; turn < MAX_PROPAGATION_TURNS; turn++) {
      const wraps = new Map<Callable, { index: number; tech: string; method: string; open: boolean }>();

      this.findWrappers(seen, wraps);

      if (!wraps.size) break;
      const names = new Set([...wraps.keys()].map((callable) => callable.name));
      const used = new Set<Callable>();

      this.resolveWrapped(names, resolver, wraps, used);

      for (const callable of wraps.keys()) seen.add(callable);
      for (let index = this.sites.length - 1; index >= 0; index--)
        if (used.has(this.sites[index].callable) && this.out.get(this.sites[index].key)?.role === 'client')
          this.sites.splice(index, 1);
      const kept = new Map(this.sites.map((known) => [known.key, known]));

      for (const [key, point] of this.out)
        if (point.kind === 'http' && point.role === 'client') {
          const known = kept.get(key);

          if (!known) this.out.delete(key);
          else if (
            known.call &&
            !this.sites.some(
              (site) =>
                site.key === key && site.file.path === point.loc.file && site.call?.line === point.loc.line,
            )
          ) {
            point.loc = { file: known.file.path, line: known.call.line };
            point.handler = known.type ? `${known.type.name}.${known.callable.name}` : known.callable.name;
          }
        }
    }
  }

  private resolveWrapped(
    names: Set<string>,
    resolver: Resolver,
    wraps: Map<Callable, { index: number; tech: string; method: string; open: boolean }>,
    used: Set<Callable>,
  ): void {
    for (const unit of this.index.units())
      if (unit.file.lang === 'typescript')
        for (const call of unit.callable.calls) {
          const target = names.has(call.name)
            ? resolver.call(call, {
                file: unit.file,
                callable: unit.callable,
                owner: unit.type,
                self: unit.type,
              })?.callable
            : undefined;

          const wrapper = target && wraps.get(target);

          if (!wrapper || target === unit.callable || !call.argumentList[wrapper.index]) continue;
          this.now = { call: call };
          const verb =
            wrapper.open &&
            call.argumentList.map((argument) => argument.properties?.method).find((argument) => argument);
          const url = this.evaluate(call.argumentList[wrapper.index], unit);

          // Un appel qui ne fait que transmettre l'adresse sera remonté au tour suivant.
          this.client(
            unit,
            call.line,
            wrapper.tech,
            verb ? this.evaluate(verb, unit).value : wrapper.method,
            url.value ? url : { value: '{url}', hints: [], complete: false },
          );

          used.add(target!);
        }
  }

  private findWrappers(
    seen: Set<Callable>,
    wraps: Map<Callable, { index: number; tech: string; method: string; open: boolean }>,
  ): void {
    for (const known of this.sites) {
      const point = this.out.get(known.key);
      const call = known.call;
      const argument = call?.argumentList[0];

      if (
        !point ||
        !call ||
        !argument ||
        point.kind !== 'http' ||
        point.role !== 'client' ||
        known.file.lang !== 'typescript' ||
        seen.has(known.callable) ||
        !ONLY_ROOT_OR_PLACEHOLDERS.test(point.path!)
      )
        continue;
      const text = argument.properties ? (argument.properties.url?.text ?? '') : argument.text;

      const index = known.callable.parameters.findIndex(
        (parameter) =>
          new RegExp(`(?<![\\w$.])${parameter.name.replace(NON_WORD, '')}(?![\\w$])`).test(text) &&
          URL_PARAMETER_NAME.test(parameter.name) &&
          STRING_OR_UNTYPED.test(parameter.type),
      );

      if (index >= 0)
        wraps.set(known.callable, {
          index,
          tech: point.tech,
          method: point.method!,
          open: call.name === 'fetch',
        });
    }
  }

  private linkQueues(): void {
    // Une file liée à un exchange reçoit les messages publiés sur cet exchange : on l'écrit sur l'abonnement.
    for (const point of this.out.values())
      if (point.role === 'subscribe' && point.tech === 'rabbitmq')
        point.exchange =
          this.bindings
            .filter((binding) => binding.queue === point.channel)
            .map((binding) => `${binding.exchange}|${binding.key}`)
            .join('\n') || undefined;
  }

  private add(
    site: Site,
    line: number,
    point: Pick<InterfacePoint, 'kind' | 'role' | 'tech' | 'label'> & Partial<InterfacePoint>,
  ): void {
    const key = `${site.file.project}|${point.kind}|${point.role}|${point.label}`;

    this.sites.push({ key, file: site.file, callable: site.callable, type: site.type, ...this.now });
    const old = this.out.get(key);

    if (old) {
      old.hints = [...new Set([...old.hints, ...(point.hints ?? [])])];

      return;
    }

    const handler =
      point.handler ??
      (site.type
        ? `${site.type.name}.${site.callable.name}`
        : site.callable.name === '<module>'
          ? site.file.path
          : site.callable.name);

    this.out.set(key, {
      hints: [],
      resolved: true,
      shape: {},
      ...point,
      key,
      project: site.file.project,
      handler,
      loc: { file: site.file.path, line },
    });
  }

  private evaluate(expression: Argument | PartialText | undefined, site: Site): Resolved {
    return this.index.evaluate(
      Array.isArray(expression) ? expression : expression?.string,
      site.file,
      site.callable,
      site.type,
    );
  }

  private many(argument: Argument | undefined, site: Site): Resolved[] {
    return argument?.items
      ? argument.items.map((argument) => this.evaluate(argument, site))
      : argument
        ? [this.evaluate(argument, site)]
        : [];
  }

  private imports(file: FileFacts, pattern: RegExp): boolean {
    return file.imports.some((imported) => pattern.test(imported.source));
  }

  private http(
    site: Site,
    line: number,
    role: 'server' | 'client',
    tech: string,
    method: string,
    path: string,
    extra: Partial<InterfacePoint> = {},
  ): void {
    const otherPath = normalizePath(path);
    const otherMethod = method.toUpperCase();

    this.add(site, line, {
      kind: 'http',
      role,
      tech,
      method: otherMethod,
      path: otherPath,
      label: `${otherMethod} ${otherPath}`,
      resolved: !ONLY_PLACEHOLDERS.test(otherPath) || role === 'server',
      ...extra,
    });
  }

  private client(
    site: Site,
    line: number,
    tech: string,
    method: string,
    url: Resolved,
    base?: Resolved,
  ): void {
    const full: Resolved =
      base && !ABSOLUTE_URL.test(url.value)
        ? {
            value: base.value.replace(TRAILING_SLASH, '') + '/' + url.value.replace(LEADING_SLASH, ''),
            hints: [...base.hints, ...url.hints],
            complete: true,
          }
        : url;

    const otherUrl = parseUrl(full);

    if (otherUrl)
      this.http(site, line, 'client', tech, method, otherUrl.path, {
        host: otherUrl.host,
        hints: otherUrl.hints,
      });
  }

  /** Méthode donnée à `fetch`. Choisie par une condition : on ne tranche pas. */
  private verbOf(argument: Argument | undefined, site: Site): string {
    return argument?.properties?.method
      ? this.evaluate(argument.properties.method, site).value
      : argument && !argument.properties && METHOD_OPTION.test(argument.text)
        ? 'ANY'
        : 'GET';
  }

  private contract(
    site: Site,
    request: string | undefined,
    result: string | undefined,
  ): Partial<InterfacePoint> {
    const from = site.type ?? site.file;

    return {
      request: request,
      response: result,
      shape: {
        ...shapeOf(this.index, request, from, 'requête'),
        ...shapeOf(this.index, result, from, 'réponse'),
      },
    };
  }

  private addMessage(
    site: Site,
    line: number,
    role: 'publish' | 'subscribe',
    tech: string,
    resolved: Resolved,
    extra: Partial<InterfacePoint> = {},
  ): void {
    const value = resolved.value.replace(QUEUE_URL, '').replace(ARN_PREFIX, '');

    if (!value) return;

    this.add(site, line, {
      kind: 'message',
      role,
      tech,
      channel: value,
      label: `${tech}:${value}`,
      resolved: !OPENING_BRACE.test(value),
      hints: resolved.hints,
      ...extra,
    });
  }

  private smallrye(site: Site, line: number, folder: string, channel: string): void {
    const config = this.index.projects.find((project) => project.id === site.file.project)!.config;
    const topic = config[`mp.messaging.${folder}.${channel}.topic`] ?? channel;

    this.addMessage(site, line, folder === 'incoming' ? 'subscribe' : 'publish', 'kafka', {
      value: topic,
      hints: [channel],
      complete: true,
    });
  }

  /** Le transport NestJS se déclare au bootstrap : on le cherche dans le module entier. */
  private nestTransport(file: FileFacts): string {
    for (const otherFile of this.index.files)
      if (otherFile.project === file.project)
        for (const callable of [
          otherFile.top,
          ...otherFile.functions,
          ...otherFile.types.flatMap((type) => type.methods),
        ]) {
          const match = NEST_TRANSPORT.exec(
            callable.body +
              callable.calls.map((call) => call.argumentList.map((argument) => argument.text).join()).join(),
          );

          if (match) return match[1] === 'RMQ' ? 'rabbitmq' : match[1].toLowerCase();
        }

    return 'kafka';
  }

  private amqp(site: Site, call: Call): void {
    const [firstArgument, secondArgument, thirdArgument] = call.argumentList;

    if (AMQP_PUBLISH_METHOD.test(call.name) && secondArgument) {
      const exchangeName = this.evaluate(firstArgument, site).value;
      const resolved = this.evaluate(secondArgument, site);

      this.addMessage(
        site,
        call.line,
        'publish',
        'rabbitmq',
        resolved.value ? resolved : this.evaluate(firstArgument, site),
        {
          exchange: exchangeName || undefined,
        },
      );
    }

    if (call.name === 'sendToQueue' && firstArgument)
      this.addMessage(site, call.line, 'publish', 'rabbitmq', this.evaluate(firstArgument, site));
    if (AMQP_CONSUME_METHOD.test(call.name) && firstArgument)
      this.addMessage(site, call.line, 'subscribe', 'rabbitmq', this.evaluate(firstArgument, site));
    if (AMQP_BIND_METHOD.test(call.name) && secondArgument)
      this.bindings.push({
        queue: this.evaluate(firstArgument, site).value,
        exchange: this.evaluate(secondArgument, site).value,
        key: thirdArgument ? this.evaluate(thirdArgument, site).value : '',
      });
  }

  private payloadType(site: Site, argument: Argument | undefined): string | undefined {
    if (!argument) return undefined;

    return (
      NEW_TYPE.exec(argument.text)?.[1] ??
      site.callable.parameters.find((parameter) => parameter.name === argument.text)?.type ??
      NEW_TYPE.exec(site.callable.locals[argument.text]?.text ?? '')?.[1]
    );
  }

  private rustContract(site: Site, callable: Callable): Partial<InterfacePoint> {
    const body = callable.parameters.find((parameter) => JSON_PARAMETER.test(parameter.type))?.type;

    return this.contract(
      site,
      body,
      callable.returnType && JSON_RETURN.test(callable.returnType)
        ? JSON_RETURN_CONTENT.exec(callable.returnType)![1]
        : undefined,
    );
  }
}

// ---------------------------------------------------------------- Appariement

const NOISE =
  /^(url|uri|base|host|hostname|api|service|services|svc|http|https|endpoint|env|process|config|port|client|app|application|server|address|addr|root|v\d+|the|rest|path|id|get)$/;

const tokens = (text: string) =>
  text
    .replace(CAMEL_CASE_BOUNDARY, '$1 $2')
    .toLowerCase()
    .split(NON_ALPHANUMERIC)
    .filter((part) => part && !NOISE.test(part))
    .map((part) => part.replace(PLURAL_S, ''));

export function projectFromHints(projects: Project[], hints: string[], host?: string): Project | undefined {
  const names = projects.map((project) => ({
    p: project,
    sets: [project.name, ...project.aliases].map((name) => ({
      raw: name.toLowerCase(),
      types: tokens(name),
    })),
  }));

  if (host) {
    const otherHost = host.toLowerCase();
    const exact = names.find((name) =>
      name.sets.some((setter) => setter.raw === otherHost || setter.raw === otherHost.split('.')[0]),
    );

    if (exact) return exact.p;
  }

  let best: { project: Project; score: number } | undefined;

  for (const otherHost of host ? [host, ...hints] : hints) {
    const otherTokens = tokens(otherHost);

    for (const name of names)
      for (const setter of name.sets) {
        if (!setter.types.length || !setter.types.every((type) => otherTokens.includes(type))) continue;
        if (!best || setter.types.length > best.score) best = { project: name.p, score: setter.types.length };
      }
  }

  return best?.project;
}

export const channelMatches = (pattern: string, channel: string, tech: string): boolean => {
  if (pattern === channel) return true;
  if (tech !== 'nats' && tech !== 'mqtt' && tech !== 'rabbitmq') return false;

  const expression = pattern
    .split(TOPIC_SEPARATOR)
    .map((part) =>
      part === '*' || part === '+'
        ? '[^./]+'
        : part === '>' || part === '#'
          ? '.*'
          : escapeAll(part, REGEX_SPECIAL),
    )
    .join('[./]');

  return new RegExp(`^${expression}$`).test(channel);
};

/** Route fournie par un autre module qui répond à cet appel. */
export function matchHttp(
  points: InterfacePoint[],
  projects: Project[],
  call: InterfacePoint,
): { server: InterfacePoint; confidence: Confidence }[] {
  const target = projectFromHints(
    projects.filter((project) => project.files > 0),
    call.hints,
    call.host,
  );

  const candidates = points
    .filter(
      (point) =>
        point.kind === 'http' &&
        point.role === 'server' &&
        (point.method === call.method || point.method === 'ANY' || call.method === 'ANY'),
    )
    .map((server) => ({ server, score: matchPath(server.path!, call.path!) }))
    .filter((match) => match.score > 0);

  if (target) {
    const own = candidates
      .filter((match) => match.server.project === target.id)
      .sort((first, second) => second.score - first.score)[0];

    if (own) return [{ server: own.server, confidence: 'haute' }];
    if (
      points.some((point) => point.kind === 'http' && point.role === 'server' && point.project === target.id)
    )
      return [];
  }

  return matchWithoutHint(call, target, candidates, points);
}

function matchWithoutHint(
  call: InterfacePoint,
  target: Project | undefined,
  candidates: { server: InterfacePoint; score: number }[],
  points: InterfacePoint[],
): { server: InterfacePoint; confidence: Confidence }[] {
  // Hôte littéral inconnu : API externe, on ne devine pas.
  if (call.host && !target) return [];
  // Il faut au moins un segment littéral en commun, sinon `/{}` correspondrait à tout.
  const good = candidates
    .filter((match) => match.score >= SURE_MATCH)
    .sort((first, second) => second.score - first.score);
  let top = good.filter((match) => match.score === good[0].score);

  if (top.length > 1) {
    // À égalité : celui que l'appelant contient, sinon celui auquel il parle déjà sans ambiguïté.
    const inner = top.filter(
      (match) => match.server.project === call.project || match.server.project.startsWith(`${call.project}/`),
    );

    const others = points.filter(
      (point) =>
        point.kind === 'http' &&
        point.role === 'client' &&
        point.project === call.project &&
        point.path !== call.path,
    );

    const known = inner.length
      ? inner
      : top.filter((match) =>
          others.some((point) =>
            points.some(
              (otherPoint) =>
                otherPoint.kind === 'http' &&
                otherPoint.role === 'server' &&
                otherPoint.project === match.server.project &&
                matchPath(otherPoint.path!, point.path!) >= SURE_MATCH,
            ),
          ),
        );

    if (known.length) top = known;
  }

  return top.map((match) => ({ server: match.server, confidence: top.length === 1 ? 'moyenne' : 'faible' }));
}

export const messageMatches = (isPublic: InterfacePoint, sub: InterfacePoint): boolean => {
  if (isPublic.tech !== sub.tech || !isPublic.resolved || !sub.resolved) return false;
  if (sub.exchange && isPublic.exchange)
    return sub.exchange.split('\n').some((line) => {
      const [exchangeName, key] = line.split('|');

      return (
        exchangeName === isPublic.exchange && (!key || channelMatches(key, isPublic.channel!, 'rabbitmq'))
      );
    });

  return channelMatches(sub.channel!, isPublic.channel!, isPublic.tech);
};

export function linkProjects(points: InterfacePoint[], projects: Project[]): ProjectLink[] {
  const links: ProjectLink[] = [];

  for (const point of points.filter((point) => point.role === 'client')) {
    if (point.kind === 'http') {
      for (const match of matchHttp(points, projects, point))
        if (match.server.project !== point.project)
          links.push({
            from: point.project,
            to: match.server.project,
            kind: 'http',
            label: match.server.label,
            tech: point.tech,
            confidence: match.confidence,
            evidence: [point.loc, match.server.loc],
            target: match.server.key,
          });
    } else
      for (const otherPoint of points.filter(
        (otherPoint) =>
          otherPoint.kind === 'grpc' &&
          otherPoint.role === 'server' &&
          otherPoint.label === point.label &&
          otherPoint.project !== point.project,
      ))
        links.push({
          from: point.project,
          to: otherPoint.project,
          kind: 'grpc',
          label: otherPoint.label,
          tech: point.tech,
          confidence: 'haute',
          evidence: [point.loc, otherPoint.loc],
          target: otherPoint.key,
        });
  }

  linkMessages(points, links);

  return links;
}

function linkMessages(points: InterfacePoint[], links: ProjectLink[]): void {
  for (const point of points.filter((point) => point.role === 'publish'))
    for (const otherPoint of points.filter(
      (otherPoint) =>
        otherPoint.role === 'subscribe' &&
        otherPoint.project !== point.project &&
        messageMatches(point, otherPoint),
    ))
      links.push({
        from: point.project,
        to: otherPoint.project,
        kind: 'message',
        label: point.channel!,
        tech: point.tech,
        confidence: 'haute',
        evidence: [point.loc, otherPoint.loc],
        channel: `${point.tech}:${point.channel}`,
        target: point.key,
      });
}
