#!/bin/sh
# 生成长期有效的自签名 macOS 代码签名证书，并打包成 electron-builder 可用的 p12 + base64。
# 只在 macOS 上运行（需要系统自带 openssl / security）。
# 用法: sh tools/make-mac-signing-cert.sh [输出目录，默认 ./mac-sign]
# 输出:
#   mac-sign/yinshu-sign-100y.p12         -> 上传为 GitHub Secret MAC_CSC_LINK 的 base64
#   mac-sign/p12.base64                   -> 直接作为 MAC_CSC_LINK 的值（base64 编码的 p12）
#   mac-sign/p12-password.txt             -> 作为 MAC_CSC_KEY_PASSWORD（自签证书无 Apple 校验）
#   mac-sign/yinshu-sign-100y.pem         -> 证书 PEM（公开，可留档）
#   mac-sign/README.txt                   -> 字段与有效期说明
# 重要：生成一次后请妥善保存这些文件（尤其 p12 + 密码），以后每次构建都复用同一套，不要重新生成。
set -eu

OUT="${1:-./mac-sign}"
CN="Yinshu Super DJ Mix Code Signing"
DAYS="${DAYS:-36500}"
KEY_BITS="${KEY_BITS:-2048}"

mkdir -p "$OUT"
if [ -e "$OUT/yinshu-sign-100y.p12" ]; then
  echo "❌ $OUT/yinshu-sign-100y.p12 已存在，为保护现有签名身份不重复生成；如确要新建请指定其它输出目录。"
  exit 1
fi

echo "生成 RSA 私钥与自签证书（CN=$CN，有效期=${DAYS}天）..."
openssl req -x509 -newkey "rsa:${KEY_BITS}" -sha256 -days "$DAYS" -nodes \
  -keyout "$OUT/yinshu-sign-100y.key" \
  -out "$OUT/yinshu-sign-100y.pem" \
  -subj "/CN=${CN}" \
  -addext "keyUsage=digitalSignature" \
  -addext "extendedKeyUsage=codeSigning" \
  -addext "basicConstraints=critical,CA:false"

echo "打包为 PKCS#12..."
PASSWORD="$(openssl rand -hex 16)"
openssl pkcs12 -export -inkey "$OUT/yinshu-sign-100y.key" -in "$OUT/yinshu-sign-100y.pem" \
  -name "$CN" -out "$OUT/yinshu-sign-100y.p12" -passout "pass:${PASSWORD}"

printf '%s' "${PASSWORD}" > "$OUT/p12-password.txt"
base64 < "$OUT/yinshu-sign-100y.p12" | tr -d '\n' > "$OUT/p12.base64"

cat > "$OUT/README.txt" <<EOF
macOS 代码签名自签证书（长期有效，${DAYS} 天）
证书名（CN）: ${CN}
证书文件: yinshu-sign-100y.pem（公开可留档）
私钥文件: yinshu-sign-100y.key（保密，务必备份）
p12 文件 : yinshu-sign-100y.p12（保密，含私钥）
p12 密码: 见 p12-password.txt

GitHub Secrets 需要配置：
  MAC_CSC_LINK          = 文件 p12.base64 的全部内容（已 base64，不要再手动转码）
  MAC_CSC_KEY_PASSWORD  = 文件 p12-password.txt 的全部内容

以后每次构建都复用同一套 p12（相同证书身份）。不要重新运行本脚本生成新证书，也不要用 ad-hoc。
私钥/密码只保存在本机与 GitHub Secrets，勿提交进仓库。
EOF

echo "✅ 已生成：$OUT/yinshu-sign-100y.p12"
echo "   MAC_CSC_LINK = $OUT/p12.base64（内容）"
echo "   MAC_CSC_KEY_PASSWORD = $OUT/p12-password.txt（内容）"
echo "   证书有效期至: $(openssl x509 -in "$OUT/yinshu-sign-100y.pem" -noout -enddate | cut -d= -f2-)"
