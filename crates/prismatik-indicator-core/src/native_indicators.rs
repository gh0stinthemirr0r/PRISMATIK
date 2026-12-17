//! Native close-price indicators. Warmup counts bars without a usable output
//! (`DOCS/spec/STRATEGY_IR.md` §3). Both paths return NaN during warmup.

use crate::{
    Bar, Indicator, IndicatorDescriptor, IndicatorError, NativeIndicatorKind, WarmupBehavior,
};
use std::collections::VecDeque;

fn descriptor(kind: NativeIndicatorKind, name: &str, warmup_len: usize) -> IndicatorDescriptor {
    IndicatorDescriptor {
        id: kind.to_string(),
        kind: kind.to_string(),
        name: name.to_owned(),
        warmup_len,
        warmup_behavior: WarmupBehavior::Nan,
        provenance: "prismatik-native-v1".into(),
    }
}

fn check_period(period: usize) -> Result<(), IndicatorError> {
    if period == 0 {
        return Err(IndicatorError::InvalidInput(
            "period must be positive".into(),
        ));
    }
    Ok(())
}

fn finite(value: f64) -> Result<f64, IndicatorError> {
    if value.is_finite() {
        Ok(value)
    } else {
        Err(IndicatorError::InvalidInput(
            "non-finite close or arithmetic overflow".into(),
        ))
    }
}

fn mean(closes: impl ExactSizeIterator<Item = f64>) -> f64 {
    let count = closes.len() as f64;
    closes.sum::<f64>() / count
}

fn stddev(closes: impl ExactSizeIterator<Item = f64> + Clone) -> f64 {
    let center = mean(closes.clone());
    let count = closes.len() as f64;
    let sum = closes.map(|close| (close - center).powi(2)).sum::<f64>();
    (sum / count).sqrt()
}

// Simple rolling gains and losses. A flat window has no net direction.
fn rsi(closes: impl Iterator<Item = f64> + Clone) -> f64 {
    let mut gains = 0.0;
    let mut losses = 0.0;
    for (previous, current) in closes.clone().zip(closes.skip(1)) {
        let change = current - previous;
        if change > 0.0 {
            gains += change;
        } else {
            losses -= change;
        }
    }
    let movement = gains + losses;
    if movement == 0.0 {
        50.0
    } else if movement.is_finite() {
        100.0 * (gains / movement)
    } else {
        f64::NAN // converted to InvalidInput by the caller
    }
}

// The rolling indicators differ only in the final calculation and the
// number of prior bars needed. Keep at most one complete lookback.
macro_rules! rolling_indicator {
    ($ty:ident, $kind:ident, $label:literal, $calc:ident, $extra:literal) => {
        #[doc = $label]
        #[derive(Debug)]
        pub struct $ty {
            descriptor: IndicatorDescriptor,
            closes: VecDeque<f64>,
        }

        impl $ty {
            /// Construct an indicator with a positive lookback period.
            pub fn new(period: usize) -> Result<Self, IndicatorError> {
                check_period(period)?;
                let length = period
                    .checked_add($extra)
                    .ok_or_else(|| IndicatorError::InvalidInput("period overflow".into()))?;
                Ok(Self {
                    descriptor: descriptor(NativeIndicatorKind::$kind, $label, length - 1),
                    closes: VecDeque::new(),
                })
            }
        }

        impl Indicator for $ty {
            fn descriptor(&self) -> &IndicatorDescriptor {
                &self.descriptor
            }
            fn warmup_len(&self) -> usize {
                self.descriptor.warmup_len
            }

            fn evaluate(&self, window: &[Bar]) -> Result<f64, IndicatorError> {
                let length = self.warmup_len() + 1;
                let tail = &window[window.len().saturating_sub(length)..];
                let closes = tail.iter().map(|bar| bar.close);
                if tail.len() < length {
                    for close in closes {
                        finite(close)?;
                    }
                    return Ok(f64::NAN);
                }
                finite($calc(closes))
            }

            fn next(&mut self, bar: &Bar) -> Result<f64, IndicatorError> {
                let close = finite(bar.close)?;
                if self.closes.len() > self.warmup_len() {
                    self.closes.pop_front();
                }
                self.closes.push_back(close);
                if self.closes.len() <= self.warmup_len() {
                    return Ok(f64::NAN);
                }
                finite($calc(self.closes.iter().copied()))
            }
        }
    };
}

rolling_indicator!(SmaIndicator, Sma, "Simple Moving Average", mean, 0);
rolling_indicator!(StdDevIndicator, StdDev, "Standard Deviation", stddev, 0);
rolling_indicator!(RsiIndicator, Rsi, "Relative Strength Index", rsi, 1);

/// Exponential moving average seeded with the first close.
#[derive(Debug)]
pub struct EmaIndicator {
    descriptor: IndicatorDescriptor,
    multiplier: f64,
    value: Option<f64>,
    remaining: usize,
}

impl EmaIndicator {
    /// Construct an EMA with smoothing factor `2 / (period + 1)`.
    pub fn new(period: usize) -> Result<Self, IndicatorError> {
        check_period(period)?;
        Ok(Self {
            descriptor: descriptor(
                NativeIndicatorKind::Ema,
                "Exponential Moving Average",
                period - 1,
            ),
            multiplier: 2.0 / (period as f64 + 1.0),
            value: None,
            remaining: period - 1,
        })
    }

    fn update(&self, previous: Option<f64>, close: f64) -> Result<f64, IndicatorError> {
        finite(close)?;
        match previous {
            Some(value) => finite(close * self.multiplier + value * (1.0 - self.multiplier)),
            None => Ok(close),
        }
    }
}

impl Indicator for EmaIndicator {
    fn descriptor(&self) -> &IndicatorDescriptor {
        &self.descriptor
    }
    fn warmup_len(&self) -> usize {
        self.descriptor.warmup_len
    }

    fn evaluate(&self, window: &[Bar]) -> Result<f64, IndicatorError> {
        let mut value = None;
        for bar in window {
            value = Some(self.update(value, bar.close)?);
        }
        if window.len() <= self.warmup_len() {
            return Ok(f64::NAN);
        }
        Ok(value.unwrap_or(f64::NAN))
    }

    fn next(&mut self, bar: &Bar) -> Result<f64, IndicatorError> {
        let value = self.update(self.value, bar.close)?;
        self.value = Some(value);
        if self.remaining > 0 {
            self.remaining -= 1;
            return Ok(f64::NAN);
        }
        Ok(value)
    }
}

/// MACD line, the difference of two exponential moving averages.
#[derive(Debug)]
pub struct MacdLineIndicator {
    descriptor: IndicatorDescriptor,
    fast: EmaIndicator,
    slow: EmaIndicator,
}

impl MacdLineIndicator {
    /// Use a fast period half the slow period, rounded down.
    pub fn new(slow_period: usize) -> Result<Self, IndicatorError> {
        Self::with_periods(slow_period / 2, slow_period)
    }

    /// Configure both periods explicitly.
    pub fn with_periods(fast_period: usize, slow_period: usize) -> Result<Self, IndicatorError> {
        if fast_period >= slow_period {
            return Err(IndicatorError::InvalidInput(
                "fast period must be shorter than slow period".into(),
            ));
        }
        Ok(Self {
            descriptor: descriptor(NativeIndicatorKind::MacdLine, "MACD Line", slow_period - 1),
            fast: EmaIndicator::new(fast_period)?,
            slow: EmaIndicator::new(slow_period)?,
        })
    }

    fn difference(fast: f64, slow: f64) -> Result<f64, IndicatorError> {
        if slow.is_nan() {
            return Ok(f64::NAN);
        }
        finite(fast - slow)
    }
}

impl Indicator for MacdLineIndicator {
    fn descriptor(&self) -> &IndicatorDescriptor {
        &self.descriptor
    }
    fn warmup_len(&self) -> usize {
        self.descriptor.warmup_len
    }

    fn evaluate(&self, window: &[Bar]) -> Result<f64, IndicatorError> {
        Self::difference(self.fast.evaluate(window)?, self.slow.evaluate(window)?)
    }

    fn next(&mut self, bar: &Bar) -> Result<f64, IndicatorError> {
        Self::difference(self.fast.next(bar)?, self.slow.next(bar)?)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bar(close: f64) -> Bar {
        Bar {
            open: close,
            high: close,
            low: close,
            close,
            volume: 1.0,
        }
    }

    #[test]
    fn rolling_calculations_use_the_requested_tail() {
        let bars = [bar(500.0), bar(1.0), bar(4.0), bar(3.0)];
        assert_eq!(SmaIndicator::new(2).unwrap().evaluate(&bars).unwrap(), 3.5);
        assert_eq!(
            StdDevIndicator::new(2).unwrap().evaluate(&bars).unwrap(),
            0.5
        );
        let rsi = RsiIndicator::new(2).unwrap();
        assert_eq!(rsi.evaluate(&bars).unwrap(), 75.0);
        assert_eq!(rsi.evaluate(&[bar(10.0); 3]).unwrap(), 50.0);
        let bars = [bar(10.0), bar(20.0), bar(30.0)];
        assert_eq!(EmaIndicator::new(3).unwrap().evaluate(&bars).unwrap(), 22.5);
        assert_eq!(
            MacdLineIndicator::with_periods(1, 3)
                .unwrap()
                .evaluate(&bars)
                .unwrap(),
            7.5
        );
    }

    #[test]
    fn warmup_and_streaming_match_batch() {
        let mut indicators: Vec<Box<dyn Indicator>> = vec![
            Box::new(SmaIndicator::new(3).unwrap()),
            Box::new(StdDevIndicator::new(3).unwrap()),
            Box::new(RsiIndicator::new(3).unwrap()),
            Box::new(EmaIndicator::new(3).unwrap()),
            Box::new(MacdLineIndicator::with_periods(2, 4).unwrap()),
        ];
        let bars = [
            bar(10.0),
            bar(20.0),
            bar(30.0),
            bar(11.0),
            bar(7.0),
            bar(0.0),
        ];
        for indicator in &mut indicators {
            assert_eq!(indicator.warmup_len(), indicator.descriptor().warmup_len);
            assert!(NativeIndicatorKind::ALL
                .iter()
                .any(|kind| kind.as_str() == indicator.descriptor().kind && kind.is_implemented()));
            for (i, bar) in bars.iter().enumerate() {
                let streamed = indicator.next(bar).unwrap();
                let batch = indicator.evaluate(&bars[..=i]).unwrap();
                if i < indicator.warmup_len() {
                    assert!(streamed.is_nan() && batch.is_nan());
                } else {
                    assert!(streamed.is_finite());
                    assert_eq!(streamed, batch);
                }
            }
        }
    }

    #[test]
    fn invalid_periods_and_non_finite_data_are_rejected() {
        assert!(SmaIndicator::new(0).is_err());
        assert!(RsiIndicator::new(usize::MAX).is_err());
        assert!(EmaIndicator::new(0).is_err());
        assert!(MacdLineIndicator::with_periods(3, 2).is_err());
        let mut ema = EmaIndicator::new(1).unwrap();
        assert!(ema.next(&bar(f64::INFINITY)).is_err());
        assert_eq!(ema.next(&bar(12.0)).unwrap(), 12.0);
    }
}
