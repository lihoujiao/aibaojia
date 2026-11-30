/** 登录页只在 /api/me 返回 200 时进入应用。过期、退出和未登录都继续显示验证码表单。 */
export function shouldEnterApp(meStatus: number): boolean {
  return meStatus === 200;
}
