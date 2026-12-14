import assert from "node:assert/strict"
import test from "node:test"
import { isNewsMaterial, leadsFromNews, looksLikeJunkName, operatorLike } from "./news"

test("treats the Brazil cement headlines as news and pulls the company out", () => {
  const headline = "巴西Cimento Itambé投产60万吨水泥熟料项目"
  const url = "https://www.cei.cn/defaultsite/s/article/2025/09/02/4b4ff607.html"
  assert.equal(isNewsMaterial(headline, url), true)
  assert.deepEqual(leadsFromNews(headline), ["Cimento Itambé"])
  assert.equal(operatorLike("Cimento Itambé"), true)

  assert.equal(
    isNewsMaterial("巴西水泥制造行业开公司需要满足哪些条件，硬性要求", "https://www.zcqtz.com/news/3338411.html"),
    true,
  )
  assert.deepEqual(leadsFromNews("巴西水泥制造行业开公司需要满足哪些条件，硬性要求"), [])
  assert.equal(isNewsMaterial("半年巨亏8000万的巴西水泥商 中国企业为何争相收购?", "https://eu.36kr.com/zh/p/4086041991752071"), true)
  assert.deepEqual(leadsFromNews("大摩：华新建材敲定巴西收购交易 新增1700万吨海外水泥产能"), ["华新建材"])
  assert.equal(isNewsMaterial("喜报", "https://mp.weixin.qq.com/s?__biz=Mz&mid=1"), true)
  assert.equal(leadsFromNews("国泰海通证券：海外水泥国别研究系列：水泥出海国别研究之巴西").includes("国泰海通证券"), false)
})

test("rejects a bare year and keeps a company name", () => {
  assert.equal(looksLikeJunkName("2025"), true)
  assert.equal(looksLikeJunkName("2025-2032年环境法律"), true)
  assert.equal(looksLikeJunkName("Ciments du Maroc"), false)
  assert.equal(looksLikeJunkName("华新建材"), false)
})

test("does not treat a company homepage title as news", () => {
  assert.equal(isNewsMaterial("Ciments du Maroc | Accueil", "https://www.cimentsdumaroc.com/fr"), false)
  assert.equal(operatorLike("喜报"), false)
  assert.equal(operatorLike("建材"), false)
})
