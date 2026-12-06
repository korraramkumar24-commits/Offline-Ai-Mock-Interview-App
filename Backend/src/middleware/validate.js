module.exports = (schema, source = 'body') => (req, res, next) => {
  const { error, value } = schema.validate(req[source], { abortEarly: false, stripUnknown: true, convert: true });
  if (error) {
    return res.status(400).json({
      success: false,
      error: { code: 'VALIDATION_ERROR', message: 'Request validation failed.', details: error.details.map((item) => item.message) }
    });
  }
  if (source === 'query' || source === 'params') req[`validated${source[0].toUpperCase()}${source.slice(1)}`] = value;
  else req[source] = value;
  next();
};
