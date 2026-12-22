Feature: Watching the platform

  @R50 @R51
  Scenario: A form fill crashes
    Given the worker fails while filling a form
    When the error is reported
    Then it holds the job ID, stage and error code
    And it holds no answers, profile text, screenshots or tokens

  @R50
  Scenario: Reporting is not set up
    Given no GlitchTip address is configured
    When an error happens
    Then it is only logged locally
