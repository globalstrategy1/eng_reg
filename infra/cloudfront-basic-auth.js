// CloudFront Function "krx-basic-auth" (viewer-request). 모든 요청에서 아이디/비밀번호를 확인합니다.
// 실제 값은 저장소에 넣지 않습니다. 비밀번호를 바꿀 때는 README의 "비밀번호 바꾸기"를 따르세요.
//   CREDENTIAL = base64("아이디:비밀번호")   예) printf 'myid:mypassword' | base64
function handler(event) {
  var req = event.request;
  var a = req.headers.authorization;
  if (!a || a.value !== 'Basic __CREDENTIAL__') {
    return { statusCode: 401, statusDescription: 'Unauthorized',
      headers: { 'www-authenticate': { value: 'Basic realm="KRX Translation Review", charset="UTF-8"' }, 'cache-control': { value: 'no-store' } } };
  }
  return req;
}
