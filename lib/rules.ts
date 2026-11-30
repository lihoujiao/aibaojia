export const DISCLAIMER = "页面示意·商品与价格均为示例、非已上线产品";

export const TARGET_DOMAIN = "ai.fde100.com.cn";

export const TARGET_DOMAIN_NOTE =
  "ai.fde100.com.cn 记为待配置的目标域名。当前预览没有绑定该域名，没有改动现网 DNS、证书或生产配置，也不能把它写成已经上线。";

/** 第一轮临时规则，保留作历史。2026-11-16 21:43 起被已确认规则替代的部分见 docs/需求记录.md。 */
export const HISTORICAL_ROUND1 = {
  recordedAt: "2026-11-16 第一轮",
  commission:
    "建议/临时：平台价 = 底价 + 底价 × 佣金比例，佣金按分四舍五入。比例放在配置里，只为跑通流程，不是已定案的计收方式。",
  unit: "待确认：单位只作记录，例如斤、箱、件。本轮不设默认换算公式，也不把不同单位的数量加总。",
  deduction: "建议/临时：现货在出库确认时做原子扣减。库存不足就拒绝，扣完前不预占。正式的扣减或预占时点仍待确认。",
  stack: "建议/临时：单一 Next.js Web 应用 + Node 内置 SQLite（node:sqlite）。这不是已确认的最终技术栈。",
  auth: "演示身份点击进入，不使用密码。这不是生产认证。",
} as const;

export const COMMISSION_RULE =
  "已确认：平台价 = 商家底价 + 按底价计算的可配置比例佣金，默认 5%。商家和平台都保存了费率时，平台设置优先于商家设置。显式 0、平台未设置时是否沿用商家费率，本次没有细化。";

export const UNIT_RULE =
  "已确认：换算比例按商品保存，不能串用。换算采用四舍五入。保留几位和最小计量精度仍未指定；当前按基准单位整数存储，这是实现限制。历史单据仍快照当时比例和结果。";

export const DEDUCTION_RULE =
  "已确认：下单预占。部分出库按实际数量各减一次现货和对应预占，未出部分继续预占。取消或已被判定超时后立即释放剩余预占。超时时长可配置，未配置时不会自动超时，开发不设默认时长。已保存的时长会写进新订单快照，到期后自动判定并释放剩余预占。配置变更是否追溯旧订单仍待确认，当前不改写已有订单。";

export const OVERLAP_RULE =
  "建议/临时：同一时刻如果有多条未过期报价，采用创建时间最新的一条。已经过期的报价，即使创建更晚，也不能当作有效实时价。这一条没有在 2026-11-16 21:43 的确认里改写。";

export const UNIMPLEMENTED_FLOWS =
  "退货、盘点、调拨仍未实现。取消、已被判定超时后的立即释放，以及部分出库，已按确认口径实现。谁可以改超时配置、变更是否追溯已有订单，仍未指定。已保存的时长只作用于带快照的新订单。";

export const TIMEOUT_SCAN_NOTE =
  "本地常驻进程大约每 15 秒查看一次哪些订单已经到达自己的截止时间。这 15 秒只属于本机定时器，不是订单超时时长，也不能在未配置时充当默认时长，更不是生产平台的调度频率。生产环境不依赖这个定时器。";

export const DEFAULT_COMMISSION_BPS = 500;

export const ROUNDING_RULE =
  "已确认：单位换算采用四舍五入。具体保留几位、最小计量单位仍未指定。当前库存按基准单位的整数保存，这是实现限制，不是已确认的业务精度。";

export const STACK_NOTE =
  "已确认使用 TypeScript 和 PostgreSQL，登录方式为手机验证码。短信产品按官方号码认证 Dypnsapi 2017-05-25 实现。Next.js 仍是当前实现选择，不能把整个技术栈说成都已确认。";

export const SMS_NOTE =
  "号码认证发送与核验代码已按官方接口接好，但签名、模板参数和凭据都还没有核验注入。缺任何一项都会拒绝发送，不会改用模拟短信冒充成功。验证码不会出现在页面或日志里。";

export const OUT_OF_SCOPE = [
  "智能客服",
  "跨商家比价",
  "尾货 / 秒单拍卖",
  "订单四流合一",
  "预订单 / 需求市场",
  "易货",
  "沪滇帮扶与公益助老",
  "产业招商",
] as const;

export const VIRTUAL_PHONES = [
  { phone: "13800000001", title: "示例商家甲", roleLabel: "供货方" },
  { phone: "13800000002", title: "示例商家乙", roleLabel: "供货方" },
  { phone: "13800000003", title: "示例农业集团", roleLabel: "集团" },
  { phone: "13800000004", title: "平台管理", roleLabel: "平台" },
  { phone: "13800000005", title: "客服示例", roleLabel: "客服" },
] as const;

/**
 * 商家入驻 MVP 的工作假设。每一条都未确认，页面和接口不能把它们写成已定规则。
 * 公开路径和审核路径只是技术选择。
 */
export const MERCHANT_ONBOARDING_TEXT_MAX = 80;
export const MERCHANT_ONBOARDING_LIST_LIMIT = 200;
export const MERCHANT_ONBOARDING_NOTES = [
  "待确认：申请表字段为商家名称、联系人、联系电话。",
  "待确认：商家名称和联系人暂按最多 80 个字保存。",
  "待确认：联系电话沿用现有大陆 11 位手机号；审核通过后，这个号码成为商家登录手机号。",
  "待确认：通过后创建的账号使用现有供货方角色，不新增权限。登录显示名使用联系人，商家名称写入商家记录，且不加入集团。",
  "待确认：状态为待审核、通过、驳回。只有平台角色可以审核。",
  "待确认：同一手机号在待审核或已可登录时不能再次提交；驳回后可以重新提交。审核时若手机号已被占用，申请保持待审核，不自动驳回。",
  "待确认：通过后不单独写入费率，报价沿用现有默认佣金，直到商家或平台自行保存。",
  "待确认：公开页路径 /apply、审核页路径 /applications 只是技术选择，不是已确认的业务名称。",
  "待确认：审核列表向平台展示完整联系电话，最多返回最近 200 条，待审核排在前面。",
] as const;

/**
 * 商品图片和详情图文的工作假设。每一条都未确认。
 * 图片字节放在应用已经使用的 PostgreSQL 里，没有新建存储。
 */
export const PRODUCT_MEDIA_MAIN_MAX = 6;
export const PRODUCT_MEDIA_DETAIL_MAX = 8;
export const PRODUCT_MEDIA_BLOCK_MAX = 30;
export const PRODUCT_MEDIA_PARAGRAPH_MAX = 1000;
export const PRODUCT_MEDIA_BYTE_MAX = 512 * 1024;
/** 商品录入页的工作假设。条码和「在商品页记底价」都未确认。 */
export const PRODUCT_BARCODE_MAX = 64;
export const PRODUCT_ENTRY_NOTES = [
  "待确认：条码可以不填，不校验格式，也不要求唯一。暂按最多 64 个字符保存。",
  "待确认：在商品页填写底价并写上开始和结束时间，会按现有报价规则新增一条报价，不改写已有报价。不填底价就不会产生报价。",
  "待确认：商品页预填的开始和结束时间只是方便填写，不是已确认的默认报价时长。有效平台价和佣金仍只看当前有效报价。",
  "待确认：列表小图只对所属供货方显示。宽屏和窄屏都用现有商品卡片，不另做收银表格。",
  "待确认：新建商品时可以先选择主图，商品保存成功后再上传。主图不是必填。上传失败时商品仍保留，可打开商品继续传。",
] as const;

export const PRODUCT_MEDIA_NOTES = [
  "待确认：主图不是新建商品的必填项。可以上传 1 到 6 张，多张按上传顺序轮播，本次不能拖拽排序。",
  "待确认：单张不超过 512 KB，只接受 JPEG、PNG、WebP。",
  "待确认：详情是基础图文混排，由文字段落和插入的详情图片组成，不是完整排版编辑器。详情图片最多 8 张。",
  "待确认：商品名称、库存和报价仍按原有范围给平台和所属集团查看。商品图片和详情图文这次只对所属供货方返回。其他商家、平台、集团、客服和未登录用户都不能读取图片。",
] as const;

export const OTP_LIMITS = {
  codeDigits: 6,
  ttlMs: 5 * 60 * 1000,
  maxSendsPerPhone: 3,
  maxSendsPerIp: 10,
  windowMs: 10 * 60 * 1000,
  maxAttempts: 5,
  note: "建议：6 位、5 分钟过期、单号码 10 分钟最多 3 次、单 IP 10 分钟最多 10 次、单次挑战最多 5 次错误。这些数字不是业务方另行确认的阈值。",
} as const;
