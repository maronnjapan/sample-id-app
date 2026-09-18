# ============================================
# 証明書 (ACM, DNS 検証) と DNS レコード (Route53)
# ============================================
resource "aws_acm_certificate" "this" {
  domain_name       = var.domain_name
  validation_method = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "cert_validation" {
  for_each = { for dvo in aws_acm_certificate.this.domain_validation_options : dvo.domain_name => dvo }

  zone_id         = var.hosted_zone_id
  name            = each.value.resource_record_name
  type            = each.value.resource_record_type
  records         = [each.value.resource_record_value]
  ttl             = 60
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "this" {
  certificate_arn         = aws_acm_certificate.this.arn
  validation_record_fqdns = [for r in aws_route53_record.cert_validation : r.fqdn]
}

resource "aws_route53_record" "this" {
  zone_id = var.hosted_zone_id
  name    = var.domain_name
  type    = "A"

  alias {
    name                   = aws_lb.this.dns_name
    zone_id                = aws_lb.this.zone_id
    evaluate_target_health = true
  }
}

# ============================================
# ALB。ポートごとに UI / ZMS / ZTS へ振り分ける (ALB で TLS を終端し、タスクへは自前証明書の HTTPS で転送)
# ============================================
locals {
  services = {
    ui  = { port = 443, health_check_path = "/status" }
    zms = { port = 4443, health_check_path = "/zms/v1/status" }
    zts = { port = 8443, health_check_path = "/zts/v1/status" }
  }
}

resource "aws_lb" "this" {
  name               = local.name
  load_balancer_type = "application"
  subnets            = aws_subnet.public[*].id
  security_groups    = [aws_security_group.alb.id]
}

resource "aws_lb_target_group" "this" {
  for_each = local.services

  name        = "${local.name}-${each.key}"
  vpc_id      = aws_vpc.this.id
  target_type = "ip" # Fargate のタスクを IP で登録する
  protocol    = "HTTPS"
  port        = each.value.port

  health_check {
    protocol = "HTTPS"
    path     = each.value.health_check_path
    matcher  = "200"
    interval = 30
  }
}

resource "aws_lb_listener" "this" {
  for_each = local.services

  load_balancer_arn = aws_lb.this.arn
  port              = each.value.port
  protocol          = "HTTPS"
  ssl_policy        = "ELBSecurityPolicy-TLS13-1-2-2021-06"
  certificate_arn   = aws_acm_certificate_validation.this.certificate_arn

  default_action {
    type             = "forward"
    target_group_arn = aws_lb_target_group.this[each.key].arn
  }
}
